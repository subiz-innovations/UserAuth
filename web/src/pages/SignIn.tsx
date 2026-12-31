import { Alert, Button, Checkbox, Input } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { ApiError, call, queryClient } from '../api';
import { Field, required } from '../ui';

type Step = { status: 'password' | 'mfa' | 'enroll'; token: string };
type Answer = Step | { status: 'ok'; recoveryCodes?: string[] };

export function Gate({ children }: { children: ReactNode }) {
  return (
    <div className="gate">
      <div className="wall" aria-hidden>{Array.from({ length: 48 }, (_, i) => <i key={i} className={i === 26 ? 'yours' : ''} />)}</div>
      <main className="gate-panel"><div><div className="brand"><img src="/icon.svg" alt="" /> userauth</div>{children}</div></main>
    </div>
  );
}

export function SignIn({ next }: { next: string | null }) {
  const [step, setStep] = useState<Step | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const enter = () => void queryClient.invalidateQueries({ queryKey: ['/me'] });

  const handle = async (request: () => Promise<Answer>) => {
    setError(null);
    try {
      const a = await request();
      if (a.status !== 'ok') setStep(a);
      else if (a.recoveryCodes) setCodes(a.recoveryCodes);
      else enter();
    } catch (e) {
      const err = e as ApiError;
      setError(err.message);
      // A failed try gets a new token; without one the sign-in starts over.
      const token = (err.body?.mfa_token ?? err.body?.token) as string | undefined;
      if (step) setStep(token ? { ...step, token } : null);
    }
  };
  const fromSystem = next?.startsWith('/sso');
  return (
    <Gate>
      {codes ? (
        <Codes codes={codes} onDone={enter} />
      ) : step?.status === 'mfa' ? (
        <CodeForm title="Enter your code" lead="Open your authenticator app and type the 6-digit code for userauth. You can also use a recovery code." error={error} onSend={(code) => handle(() => call('POST', '/auth/mfa', { token: step.token, code }))} />
      ) : step?.status === 'password' ? (
        <NewPassword error={error} onSend={(newPassword) => handle(() => call('POST', '/auth/password', { token: step.token, newPassword }))} />
      ) : step?.status === 'enroll' ? (
        <Enroll token={step.token} error={error} onToken={(token) => setStep({ status: 'enroll', token })} onFail={(m) => { setError(m); setStep(null); }} onSend={(code) => handle(() => call('POST', '/auth/enroll/confirm', { token: step.token, code }))} />
      ) : (
        <Password error={error} fromSystem={!!fromSystem} onSend={(v) => handle(() => call('POST', '/auth/login', v))} />
      )}
    </Gate>
  );
}

const Problem = ({ text }: { text: string | null }) => (text ? <Alert type="error" showIcon title={text} style={{ marginBottom: 20 }} /> : null);

function Password({ error, onSend, fromSystem }: { error: string | null; onSend: (v: { username: string; password: string }) => Promise<void>; fromSystem: boolean }) {
  const f = useForm({ defaultValues: { username: '', password: '' } });
  return (
    <form onSubmit={(e) => void f.handleSubmit(async (v) => { await onSend(v); f.resetField('password'); })(e)}>
      <h1>Sign in</h1>
      <p>{fromSystem ? 'Sign in with your Windows account to continue to your system.' : 'Use your Windows username and password.'}</p>
      <Problem text={error} />
      <Field control={f.control} name="username" label="Username" rules={required}>{(p) => <Input {...p} size="large" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} />}</Field>
      <Field control={f.control} name="password" label="Password" rules={required}>{(p) => <Input.Password {...p} size="large" autoComplete="current-password" />}</Field>
      <Button type="primary" size="large" block htmlType="submit" loading={f.formState.isSubmitting}>Sign in</Button>
      <p className="foot">Forgot your password, or is your account locked? Contact your IT administrator.</p>
    </form>
  );
}

function CodeForm({ title, lead, error, onSend, children }: { title: string; lead: string; error: string | null; onSend: (code: string) => Promise<void>; children?: ReactNode }) {
  const f = useForm({ defaultValues: { code: '' } });
  return (
    <form onSubmit={(e) => void f.handleSubmit(async (v) => { await onSend(v.code); f.reset(); })(e)}>
      <h1>{title}</h1>
      <p>{lead}</p>
      <Problem text={error} />
      {children}
      <Field control={f.control} name="code" label="Code" rules={required}>{(p) => <Input {...p} size="large" autoFocus autoComplete="one-time-code" maxLength={24} />}</Field>
      <Button type="primary" size="large" block htmlType="submit" loading={f.formState.isSubmitting}>Confirm code</Button>
    </form>
  );
}

function Enroll({ token, error, onToken, onFail, onSend }: { token: string; error: string | null; onToken: (t: string) => void; onFail: (m: string) => void; onSend: (code: string) => Promise<void> }) {
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const start = async () => {
    try {
      const r = await call<{ token: string; secret: string; qr: string }>('POST', '/auth/enroll/start', { token });
      onToken(r.token);
      setSetup(r);
    } catch (e) {
      onFail((e as Error).message);
    }
  };
  if (!setup) {
    return (
      <div>
        <h1>Set up your authenticator app</h1>
        <p>Your account needs a second step at sign-in. Install Microsoft Authenticator or Google Authenticator on your phone first.</p>
        <Button type="primary" size="large" block onClick={() => void start()}>Show the QR code</Button>
      </div>
    );
  }
  return (
    <CodeForm title="Scan this code" lead="Add an account in the app and point your phone at the square. Then type the 6-digit code it shows." error={error} onSend={onSend}>
      <div className="qr"><img src={setup.qr} alt="QR code for your authenticator app" /><p className="muted">No camera? Type this key into the app:<br /><strong style={{ overflowWrap: 'anywhere', color: 'var(--ink)' }}>{setup.secret.match(/.{1,4}/g)!.join(' ')}</strong></p></div>
    </CodeForm>
  );
}

function Codes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [kept, setKept] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  return (
    <div>
      <h1>Keep your recovery codes</h1>
      <p>If you lose your phone, each of these signs you in once. They are shown only now.</p>
      <ul className="codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <Button block onClick={() => void navigator.clipboard.writeText(codes.join('\n')).then(() => setCopied(true))} style={{ marginBottom: 16 }}>{copied ? 'Copied' : 'Copy the codes'}</Button>
      <Checkbox checked={kept} onChange={(e) => setKept(e.target.checked)} style={{ marginBottom: 16 }}>I stored them somewhere safe</Checkbox>
      <Button type="primary" size="large" block disabled={!kept} onClick={onDone}>Continue</Button>
    </div>
  );
}

function NewPassword({ error, onSend }: { error: string | null; onSend: (p: string) => Promise<void> }) {
  const f = useForm({ defaultValues: { a: '', b: '' } });
  return (
    <form onSubmit={(e) => void f.handleSubmit((v) => onSend(v.a))(e)}>
      <h1>Choose a new password</h1>
      <p>This local account still has its temporary password. Use at least 14 characters.</p>
      <Problem text={error} />
      <Field control={f.control} name="a" label="New password" rules={{ ...required, minLength: { value: 14, message: 'Use at least 14 characters.' } }}>{(p) => <Input.Password {...p} size="large" autoFocus autoComplete="new-password" />}</Field>
      <Field control={f.control} name="b" label="New password again" rules={{ validate: (v, all) => v === all.a || 'The two passwords differ.' }}>{(p) => <Input.Password {...p} size="large" autoComplete="new-password" />}</Field>
      <Button type="primary" size="large" block htmlType="submit" loading={f.formState.isSubmitting}>Change password</Button>
    </form>
  );
}
