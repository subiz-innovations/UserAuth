import { useState, type FormEvent } from 'react';
import { world, type Fee } from './world';

const money = new Intl.NumberFormat('en-IN');

/** A small business system with its own look, to show what a connected system gets and does. */
export function Charge() {
  const d = world.desk, c = d.charge!.claims;
  const [said, setSaid] = useState<string | null>(null);
  const [token, setToken] = useState(false);
  const fees = world.db.fees.filter((f) => world.allows(c, 'charge.fee.read', f.branch));
  const has = (p: string) => c.permissions.includes(p);
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    world.addFee(String(f.get('customer')), Number(f.get('amount')));
    setSaid('Fee entered. Someone else has to approve it.');
    e.currentTarget.reset();
  };
  const approve = (f: Fee) => setSaid(world.approveFee(f) ?? `Fee ${f.id} approved.`);
  return (
    <div className="charge">
      <header><strong>Charge</strong><span>{c.name}, {c.home_branch === 'XXX' ? 'no branch' : `branch ${c.home_branch}`}</span><button onClick={() => world.leaveCharge()}>Sign out of all systems</button></header>
      <main>
        <h1>Fees</h1>
        <p>{c.roles.length ? `Your role: ${c.roles.join(', ').toLowerCase()}. ` : ''}{c.home_branch === 'XXX' ? 'You have no branch yet, so there is nothing to show.' : 'You see the branches your role covers, and nothing else.'}</p>
        {said && <p className="said" role="status">{said}</p>}
        {!has('charge.fee.read') && <p className="said">You can open Charge, but you have no role in it yet. An administrator can add one.</p>}
        {fees.length > 0 && (
          <div className="scroll"><table>
            <thead><tr><th>No.</th><th>Branch</th><th>Customer</th><th className="num">Amount</th><th>Entered by</th><th>State</th></tr></thead>
            <tbody>{fees.map((f) => (
              <tr key={f.id}><td>{f.id}</td><td>{f.branch}</td><td>{f.customer}</td><td className="num">{money.format(f.amount)}</td><td>{f.by}</td>
                <td>{f.approvedBy ? `Approved by ${f.approvedBy}` : has('charge.fee.approve') ? <button className="go" onClick={() => approve(f)} aria-label={`Approve fee ${f.id}`}>Approve</button> : 'Waiting for approval'}</td></tr>))}</tbody>
          </table></div>
        )}
        {has('charge.fee.create') && c.home_branch !== 'XXX' && (
          <form onSubmit={add}><h2>Enter a fee</h2><label>Customer<input name="customer" required maxLength={60} defaultValue="Riverside Store" /></label><label>Amount<input name="amount" type="number" min={1} max={9999999} required defaultValue={3500} /></label><button className="go">Enter fee</button></form>
        )}
        <button className="link" aria-expanded={token} onClick={() => setToken(!token)}>{token ? 'Hide' : 'Show'} what Charge received from userauth</button>
        {token && <pre>{JSON.stringify({ sub: c.sub, username: c.username, name: c.name, ...c.fields, home_branch: c.home_branch, branches: c.branches, modules: { charge: { roles: c.roles, permissions: c.permissions, permission_scope: c.permission_scope } } }, null, 2)}</pre>}
      </main>
    </div>
  );
}
