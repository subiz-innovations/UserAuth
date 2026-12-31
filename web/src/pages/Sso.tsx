import { Alert, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { call } from '../api';
import { returnToSystem } from '../leave';
import { Gate } from './SignIn';

/** A system sent its user here to sign in. By now they are, so send them back with a one-time code. */
export function Sso() {
  const [q] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    call<{ url: string }>('POST', '/sso', { clientId: q.get('client_id') ?? '', redirectUri: q.get('redirect_uri') ?? '', state: q.get('state') ?? undefined }).then((r) => returnToSystem(r.url), (e: Error) => setError(e.message));
  }, [q]);
  return (
    <Gate>
      {error ? (<><h1>You cannot open this system</h1><p>Ask your administrator if you need access.</p><Alert type="error" showIcon title={error} style={{ marginBottom: 20 }} /><Link to="/">Go to your systems</Link></>) : (<><h1>Opening your system</h1><p>One moment.</p><Spin /></>)}
    </Gate>
  );
}
