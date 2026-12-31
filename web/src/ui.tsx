import { App, Button, Empty, Input, Modal, Result, Skeleton, Tag, type ModalProps } from 'antd';
import type { ReactNode } from 'react';
import { Controller, useForm, type Control, type DefaultValues, type FieldValues, type Path, type RegisterOptions } from 'react-hook-form';
import { ApiError, useAct } from './api';

const fmt = new Intl.DateTimeFormat(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const when = (d: string | null | undefined) => (d ? fmt.format(new Date(d)) : 'Never');
export function ago(d: string | null | undefined) {
  if (!d) return 'Never';
  const s = Math.round((Date.now() - Date.parse(d)) / 1000);
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return when(d);
}
export const words = (code: string) => {
  const s = code.replaceAll('_', ' ').toLowerCase().replace(/\bmfa\b/g, 'MFA').replace(/\bad\b/g, 'AD').replace(/\bsod\b/g, 'segregation of duties');
  return s[0]!.toUpperCase() + s.slice(1);
};
export const SCOPE: Record<string, string> = { OWN_BRANCH: 'Own branch', BRANCH_AND_CHILDREN: 'Branch and those below', ALL: 'All branches' };

export function Page({ title, lead, actions, children }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {lead && <p>{lead}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
export function Section({ title, lead, actions, children }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <div>
          <h2>{title}</h2>
          {lead && <p>{lead}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Loadable<T>({ q, children }: { q: { data: T | undefined; error: Error | null; refetch: () => unknown }; children: (d: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.error) {
    const denied = q.error instanceof ApiError && q.error.status === 403;
    return <Result status={denied ? '403' : 'warning'} title={q.error.message} extra={!denied && <Button onClick={() => void q.refetch()}>Try again</Button>} />;
  }
  return <Skeleton active paragraph={{ rows: 6 }} />;
}
export const Nothing = ({ children }: { children: ReactNode }) => <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={children} />;

export function UserState({ u }: { u: { status: string; adDisabled: boolean } }) {
  if (u.adDisabled) return <Tag color="default">Disabled in AD</Tag>;
  if (u.status === 'BLOCKED') return <Tag color="error">Blocked</Tag>;
  return <Tag color="success">Active</Tag>;
}
/** "1 user", "2 users" */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const OnOff = ({ status }: { status: string }) => (status === 'ACTIVE' ? <Tag color="success">Active</Tag> : <Tag>Inactive</Tag>);
export const Code = ({ children }: { children: ReactNode }) => <span className="code">{children}</span>;
export function Branch({ code, name }: { code: string | null | undefined; name?: string }) {
  if (!code || code === 'XXX') return <Tag color="warning">No branch</Tag>;
  return <span><Code>{code}</Code>{name ? ` ${name}` : ''}</span>;
}

/** Dual control: who asked and who approved. The open place is the point of the picture. */
export function TwoKeys({ asked, askedAt, decided, decidedAt, state }: { asked: string; askedAt: string; decided?: string | null; decidedAt?: string | null; state: 'open' | 'approved' | 'rejected' | 'expired' }) {
  const second = { open: 'Waiting for a second administrator', approved: decided, rejected: decided, expired: 'Nobody decided in time' }[state];
  return (
    <div className={`keys keys-${state}`}>
      <div className="key key-set"><span className="key-hole" aria-hidden /><div><small>Asked by</small><strong>{asked}</strong><time>{ago(askedAt)}</time></div></div>
      <div className="key-bar" aria-hidden />
      <div className="key key-second"><span className="key-hole" aria-hidden /><div><small>{state === 'rejected' ? 'Rejected by' : state === 'approved' ? 'Approved by' : 'Second approver'}</small><strong>{second}</strong>{decidedAt && <time>{ago(decidedAt)}</time>}</div></div>
    </div>
  );
}

export function Field<T extends FieldValues>({ control, name, label, help, rules, children }: { control: Control<T>; name: Path<T>; label?: string; help?: ReactNode; rules?: RegisterOptions<T, Path<T>>; children: (f: { value: any; onChange: (v: any) => void; onBlur: () => void; id: string; status?: 'error' }) => ReactNode }) {
  return (
    <Controller
      control={control}
      name={name}
      rules={rules}
      render={({ field, fieldState }) => (
        <div className="field">
          {label && <label htmlFor={name}>{label}</label>}
          {children({ value: field.value, onChange: field.onChange, onBlur: field.onBlur, id: name, status: fieldState.error ? 'error' : undefined })}
          {fieldState.error ? <p className="field-error" role="alert">{fieldState.error.message || 'Fill this in.'}</p> : help ? <p className="field-help">{help}</p> : null}
        </div>
      )}
    />
  );
}

/** A dialog with a form. It stays open, with everything typed, if saving fails. */
export function FormDialog<T extends FieldValues>({ title, values, action, onSave, onClose, children, width, danger, intro, keepOpen }: { title: string; values: DefaultValues<T>; action: string; onSave: (v: T) => Promise<unknown>; onClose: () => void; children?: (c: Control<T>) => ReactNode; width?: number; danger?: boolean; intro?: ReactNode; keepOpen?: boolean }) {
  const f = useForm<T>({ defaultValues: values });
  const submit = f.handleSubmit(async (v) => {
    try {
      await onSave(v);
      if (!keepOpen) onClose(); // the caller shows a result instead
    } catch {
      /* the message is already on screen */
    }
  });
  const props: ModalProps = { okText: action, okButtonProps: { loading: f.formState.isSubmitting, danger }, cancelButtonProps: { disabled: f.formState.isSubmitting } };
  return (
    <Modal open title={title} width={width ?? 520} onOk={() => void submit()} onCancel={onClose} mask={{ closable: false }} {...props}>
      <form onSubmit={(e) => void submit(e)}>
        {intro && <p className="dialog-intro">{intro}</p>}
        {children?.(f.control)}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
export const required = { required: 'Fill this in.' };
export const reasonRule = { required: 'Give a reason.', minLength: { value: 5, message: 'Use at least 5 characters.' } };

export function ReasonDialog({ title, intro, action, danger, onSave, onClose }: { title: string; intro: ReactNode; action: string; danger?: boolean; onSave: (reason: string) => Promise<unknown>; onClose: () => void }) {
  return (
    <FormDialog<{ reason: string }> title={title} intro={intro} action={action} danger={danger} values={{ reason: '' }} onClose={onClose} onSave={(v) => onSave(v.reason)}>
      {(c) => <Field control={c} name="reason" label="Reason" help="Kept in the audit log." rules={reasonRule}>{(p) => <Input.TextArea {...p} rows={3} maxLength={500} autoFocus />}</Field>}
    </FormDialog>
  );
}

/** Asks before something that takes access away. */
export function useConfirm() {
  const { modal } = App.useApp();
  const { run } = useAct();
  return (o: { title: string; text: ReactNode; action: string; method: string; path: string; body?: unknown; done: string | ((r: any) => string) }) =>
    modal.confirm({
      title: o.title,
      content: o.text,
      okText: o.action,
      okButtonProps: { danger: true },
      onOk: async () => {
        await run(o.method, o.path, o.body, typeof o.done === 'string' ? o.done : undefined).catch(() => {});
      },
    });
}
