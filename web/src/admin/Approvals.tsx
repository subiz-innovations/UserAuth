import { Button, Input, Modal, Pagination, Segmented } from 'antd';
import { App } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAct, useGet, type Me, type Paged } from '../api';
import { Field, FormDialog, Loadable, Nothing, Page, TwoKeys, when } from '../ui';

interface Req { id: string; type: string; summary: string; reason: string; status: string; requestedBy: string; requester: string; createdAt: string; expiresAt: string; decider: string | null; decidedAt: string | null; decisionNote: string | null; targetUserId: string; target?: { username: string; displayName: string }; expired: boolean }
const RESULT: Record<string, string> = { DONE: 'Completed', REJECTED: 'Rejected', CANCELLED: 'Withdrawn', PENDING: 'Expired', APPROVED: 'Approval expired unused' };

export function Approvals({ me }: { me: Me }) {
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const [page, setPage] = useState(1);
  const q = useGet<Paged<Req>>(`/admin/requests?status=${status}&page=${page}`);
  const { run, busy } = useAct();
  const [reject, setReject] = useState<Req | null>(null);
  const [password, setPassword] = useState<Req | null>(null);
  const { modal } = App.useApp();

  const buttons = (r: Req) => {
    if (status === 'closed') return <span className="muted">{RESULT[r.status]}{r.decisionNote ? `: ${r.decisionNote}` : ''}</span>;
    const mine = r.requestedBy === me.id;
    if (r.status === 'APPROVED') return mine ? <Button type="primary" onClick={() => setPassword(r)}>Set temporary password</Button> : <span className="muted">{r.requester} sets the password by {when(r.expiresAt)}</span>;
    if (mine) return <Button loading={busy} onClick={() => void run('POST', `/admin/requests/${r.id}/decide`, { approve: false }, 'Request withdrawn').catch(() => {})}>Withdraw</Button>;
    if (r.targetUserId === me.id) return <span className="muted">This is about your own account</span>;
    return (
      <>
        <Button onClick={() => setReject(r)}>Reject</Button>
        <Button type="primary" loading={busy} onClick={() => modal.confirm({ title: 'Approve this change?', content: `${r.summary}. Your name is recorded as the second approver.`, okText: 'Approve', onOk: () => run('POST', `/admin/requests/${r.id}/decide`, { approve: true }, 'Approved').catch(() => {}) })}>Approve</Button>
      </>
    );
  };
  return (
    <Page title="Approvals" lead="Making an administrator, giving an approver role and resetting a password each need two administrators.">
      <div className="filters"><Segmented value={status} onChange={(v) => { setStatus(v as 'open' | 'closed'); setPage(1); }} options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Decided' }]} /></div>
      <Loadable q={q}>
        {(d) =>
          d.rows.length ? (
            <>
              <div>
                {d.rows.map((r) => (
                  <article className="request" key={r.id}>
                    <div>
                      <h3>{r.summary}</h3>
                      <p className="why">{r.reason}</p>
                      {r.target && <Link to={`/admin/users/${r.targetUserId}`}>Open {r.target.username}</Link>}
                    </div>
                    <TwoKeys asked={r.requester} askedAt={r.createdAt} decided={r.decider} decidedAt={r.decidedAt} state={r.expired && r.status === 'PENDING' ? 'expired' : r.status === 'PENDING' ? 'open' : ['REJECTED', 'CANCELLED'].includes(r.status) ? 'rejected' : 'approved'} />
                    <div className="page-actions" style={{ gridColumn: '1 / -1' }}>{buttons(r)}</div>
                  </article>
                ))}
              </div>
              {d.total > 25 && <Pagination style={{ marginTop: 16 }} current={page} pageSize={25} total={d.total} onChange={setPage} showSizeChanger={false} />}
            </>
          ) : (
            <Nothing>{status === 'open' ? 'Nothing is waiting for approval.' : 'No decided requests yet.'}</Nothing>
          )
        }
      </Loadable>
      {reject && (
        <FormDialog title="Reject this change?" danger action="Reject" intro={reject.summary} values={{ note: '' }} onClose={() => setReject(null)} onSave={(v) => run('POST', `/admin/requests/${reject.id}/decide`, { approve: false, note: v.note || undefined }, 'Rejected')}>
          {(c) => <Field control={c} name="note" label="Note for the other administrator (optional)">{(p) => <Input.TextArea {...p} rows={2} maxLength={500} autoFocus />}</Field>}
        </FormDialog>
      )}
      {password && <PasswordDialog r={password} onClose={() => setPassword(null)} />}
    </Page>
  );
}

function PasswordDialog({ r, onClose }: { r: Req; onClose: () => void }) {
  const { run } = useAct();
  const [result, setResult] = useState<{ changeForced: boolean } | null>(null);
  if (result) {
    return (
      <Modal open title={result.changeForced ? 'Password reset' : 'Password reset, but Windows will not force a change'} onCancel={onClose} footer={<Button type="primary" onClick={onClose}>Close</Button>}>
        <p>{result.changeForced ? 'Give the temporary password to the user in person or by phone. Windows asks for a new one at the next sign-in.' : 'This account is probably marked "password never expires" in Active Directory. Tell the user to change the password now, and ask the domain team to clear that setting.'}</p>
      </Modal>
    );
  }
  return (
    <FormDialog title={`Temporary password for ${r.target?.displayName}`} action="Reset password" intro="Written straight to Active Directory. userauth does not keep it." values={{ password: '' }} onClose={onClose} keepOpen onSave={async (v) => setResult(await run('POST', `/admin/requests/${r.id}/set-password`, v))}>
      {(c) => <Field control={c} name="password" label="Temporary password" help="The domain password policy applies." rules={{ required: 'Type a password.', minLength: { value: 8, message: 'Use at least 8 characters.' } }}>{(p) => <Input.Password {...p} autoFocus autoComplete="new-password" />}</Field>}
    </FormDialog>
  );
}
