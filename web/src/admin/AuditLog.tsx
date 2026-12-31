import { DownloadOutlined } from '@ant-design/icons';
import { Button, DatePicker, Input, Select, Table, Tag } from 'antd';
import type { Dayjs } from 'dayjs';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { qs, useGet, type Paged } from '../api';
import { Nothing, Page, when, words } from '../ui';

export interface AuditRow { id: string; time: string; actor: string; action: string; targetId: string | null; target: string | null; ip: string | null; result: string; detail: Record<string, unknown> | null }
const plain = (v: unknown): string => (v === null || v === undefined ? 'none' : typeof v === 'object' ? (Array.isArray(v) ? v.map(plain).join(', ') : Object.entries(v).map(([k, x]) => `${k} ${plain(x)}`).join(', ')) : String(v));

export function AuditTable({ q, page, pageSize, onPage }: { q: { data?: Paged<AuditRow>; isPending: boolean; error: Error | null }; page: number; pageSize: number; onPage: (p: number, s: number) => void }) {
  return (
    <Table<AuditRow> size="middle" rowKey="id" loading={q.isPending} dataSource={q.data?.rows} scroll={{ x: 900 }} locale={{ emptyText: <Nothing>{q.error?.message ?? 'No record matches.'}</Nothing> }}
      pagination={{ current: page, pageSize, total: q.data?.total, showSizeChanger: true, showTotal: (t) => `${t} records`, onChange: onPage }}
      expandable={{ rowExpandable: (r) => !!r.detail, expandedRowRender: (r) => <pre className="detail">{Object.entries(r.detail ?? {}).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}: ${plain(v)}`).join('\n')}</pre> }}
      columns={[
        { title: 'Time', className: 'nowrap', render: (_, r) => when(r.time) },
        { title: 'Who', dataIndex: 'actor' },
        { title: 'What', render: (_, r) => words(r.action) },
        { title: 'On', render: (_, r) => (r.target && r.targetId?.length === 36 && /^(USER|LOGIN|LOGOUT|MFA|ROLE_(ASS|REM)|APPLICATION_(GR|REV)|ADMIN|CHANGE|PASSWORD|SESSIONS|TOKEN)/.test(r.action) ? <Link to={`/admin/users/${r.targetId}`}>{r.target}</Link> : (r.target ?? '')) },
        { title: 'Address', dataIndex: 'ip' },
        { title: 'Result', render: (_, r) => (r.result === 'SUCCESS' ? <Tag color="success">Done</Tag> : <Tag color="error">Refused</Tag>) },
      ]} />
  );
}

export function AuditLog() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? undefined;
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const page = Number(get('page') ?? 1);
  const pageSize = Number(get('pageSize') ?? 25);
  const set = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries({ page: undefined, ...o })) v ? p.set(k, v) : p.delete(k);
    setParams(p, { replace: true });
  };
  const filter = { search: get('search'), action: get('action'), result: get('result'), from: range?.[0]?.startOf('day').toISOString(), to: range?.[1]?.add(1, 'day').startOf('day').toISOString() };
  const q = useGet<Paged<AuditRow>>(`/admin/audit${qs({ ...filter, page, pageSize })}`);
  const actions = useGet<string[]>('/admin/audit/actions');
  return (
    <Page title="Audit log" lead="Every sign-in and every change. Records can be added but never edited or deleted." actions={<Button icon={<DownloadOutlined />} href={`/api/portal/admin/reports/audit.csv${qs(filter)}`}>Export CSV</Button>}>
      <div className="filters">
        <Input.Search allowClear defaultValue={get('search')} placeholder="Person, target or IP address" onSearch={(v) => set({ search: v })} style={{ width: 280, maxWidth: '100%' }} />
        <Select allowClear showSearch={{ optionFilterProp: 'label' }} placeholder="Any action" value={get('action')} options={actions.data?.map((a) => ({ value: a, label: words(a) }))} onChange={(v) => set({ action: v })} style={{ width: 240 }} aria-label="Action" />
        <Select allowClear placeholder="Any result" value={get('result')} options={[{ value: 'SUCCESS', label: 'Done' }, { value: 'FAILURE', label: 'Refused' }]} onChange={(v) => set({ result: v })} style={{ width: 140 }} aria-label="Result" />
        <DatePicker.RangePicker allowEmpty={[true, true]} value={range} onChange={(v) => { setRange(v); set({}); }} />
      </div>
      <AuditTable q={q} page={page} pageSize={pageSize} onPage={(p, s) => set({ page: String(p), pageSize: String(s) })} />
    </Page>
  );
}
