import { UploadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Input, Select, Table, Upload } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAct, useGet } from '../api';
import { count, Code, Field, FormDialog, Nothing, OnOff, Page, required } from '../ui';

interface Row { code: string; name: string; parentCode: string | null; adValue: string | null; status: string; users: number }
type Node = Row & { children?: Node[] };
function tree(rows: Row[], parent: string | null = null): Node[] {
  return rows.filter((r) => r.parentCode === parent).map((r) => { const children = tree(rows, r.code); return children.length ? { ...r, children } : r; });
}

/** Minimal CSV reader: quoted fields, commas or semicolons. */
export function parseCsv(text: string): string[][] {
  const sep = (text.split('\n')[0]!.match(/;/g)?.length ?? 0) > (text.split('\n')[0]!.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { rows.at(-1)!.push(cell.trim()); cell = ''; }
    else if (c === '\n') { rows.at(-1)!.push(cell.trim()); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell.trim());
  return rows.filter((r) => r.some(Boolean));
}

export function Branches() {
  const q = useGet<Row[]>('/admin/branches');
  const [edit, setEdit] = useState<Row | 'new' | null>(null);
  const [find, setFind] = useState('');
  const { run } = useAct();
  const { message, modal } = App.useApp();
  const none = q.data?.find((b) => b.code === 'XXX')?.users ?? 0;
  const rows = (q.data ?? []).filter((b) => b.code !== 'XXX');
  const f = find.toLowerCase();

  const load = async (file: File) => {
    const [head, ...body] = parseCsv(await file.text());
    const at = (n: string) => head?.findIndex((h) => h.toLowerCase().replaceAll(/[ _]/g, '') === n) ?? -1;
    if (at('code') < 0 || at('name') < 0) return void message.error('The first line must name the columns: code, name, parent, ad_value.', 6);
    const cell = (r: string[], n: string) => (at(n) < 0 ? null : r[at(n)] || null);
    const items = body.map((r) => ({ code: cell(r, 'code') ?? '', name: cell(r, 'name') ?? '', parentCode: cell(r, 'parent'), adValue: cell(r, 'advalue') }));
    const r = await run('POST', '/admin/branches/import', { rows: items }).catch(() => null);
    if (r) modal[r.failed.length ? 'warning' : 'success']({ title: `${r.saved} of ${items.length} branches saved`, content: r.failed.length ? <ul>{r.failed.slice(0, 20).map((x: { code: string; message: string }) => <li key={x.code}>{x.code}: {x.message}</li>)}</ul> : undefined });
  };
  return (
    <Page title="Branches" lead="Each user belongs to one branch. Branches are deactivated, never deleted."
      actions={<><Upload accept=".csv,text/csv" showUploadList={false} beforeUpload={(file) => { void load(file); return false; }}><Button icon={<UploadOutlined />}>Import CSV</Button></Upload><Button type="primary" onClick={() => setEdit('new')}>Add branch</Button></>}>
      {none > 0 && <Alert type="warning" showIcon title={`${count(none, 'user')} without a branch. They see no branch data.`} action={<Link to="/admin/users?filter=no_branch">Show them</Link>} style={{ marginBottom: 16 }} />}
      <div className="filters"><Input.Search allowClear placeholder="Code, name or AD value" onChange={(e) => setFind(e.target.value)} style={{ width: 320, maxWidth: '100%' }} /></div>
      <Table<Node> rowKey="code" loading={q.isPending} pagination={false} scroll={{ x: 760 }} key={q.data ? 'ready' : 'wait'} expandable={{ defaultExpandAllRows: true }}
        dataSource={f ? rows.filter((r) => `${r.code} ${r.name} ${r.adValue ?? ''}`.toLowerCase().includes(f)) : tree(rows)}
        locale={{ emptyText: <Nothing>{q.error?.message ?? (f ? 'No branch matches.' : 'No branches yet. Add one, or import a CSV file with the columns code, name, parent and ad_value.')}</Nothing> }}
        columns={[
          { title: 'Branch', render: (_, r) => <><Code>{r.code}</Code> {r.name}</> },
          { title: 'Value in AD', render: (_, r) => r.adValue ?? <span className="muted">Same as code</span> },
          { title: 'Users', align: 'right', render: (_, r) => (r.users ? <Link to={`/admin/users?branch=${encodeURIComponent(r.code)}`}>{r.users}</Link> : 0) },
          { title: 'State', render: (_, r) => <OnOff status={r.status} /> },
          { title: '', align: 'right', render: (_, r) => <Button type="link" size="small" onClick={() => setEdit(r)}>Edit</Button> },
        ]} />
      {edit && (
        <FormDialog title={edit === 'new' ? 'Add branch' : `Edit branch ${edit.code}`} action={edit === 'new' ? 'Add branch' : 'Save changes'} values={edit === 'new' ? { code: '', name: '', parentCode: null as string | null, adValue: '' as string | null, status: 'ACTIVE' } : { ...edit }} onClose={() => setEdit(null)}
          onSave={({ code, name, parentCode, adValue, status }) => (edit === 'new' ? run('POST', '/admin/branches', { code, name, parentCode, adValue, status }, 'Branch added') : run('PUT', `/admin/branches/${encodeURIComponent(code!)}`, { name, parentCode, adValue, status }, 'Branch saved'))}>
          {(c) => (
            <>
              {edit === 'new' && <Field control={c} name="code" label="Code" rules={required} help="It cannot change later.">{(p) => <Input {...p} maxLength={20} autoFocus />}</Field>}
              <Field control={c} name="name" label="Name" rules={required}>{(p) => <Input {...p} maxLength={200} />}</Field>
              <Field control={c} name="parentCode" label="Belongs under (optional)">{(p) => <Select {...p} allowClear onChange={(v) => p.onChange(v ?? null)} showSearch={{ optionFilterProp: 'label' }} options={rows.filter((r) => edit === 'new' || r.code !== edit.code).map((r) => ({ value: r.code, label: `${r.code} ${r.name}` }))} />}</Field>
              <Field control={c} name="adValue" label="Value in Active Directory (optional)" help="Only needed if AD holds something other than the branch code.">{(p) => <Input {...p} value={p.value ?? ''} maxLength={256} />}</Field>
              {edit !== 'new' && <Field control={c} name="status" label="State">{(p) => <Select {...p} options={[{ value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Inactive' }]} />}</Field>}
            </>
          )}
        </FormDialog>
      )}
    </Page>
  );
}
