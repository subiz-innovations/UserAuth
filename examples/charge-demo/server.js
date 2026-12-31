// The smallest complete system that uses userauth: sign-in, a branch-filtered list, and an approval with a live check.
// Fees and sessions live in memory here. A real system keeps them in its database.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { UserAuth, UserAuthError } from '@userauth/client';

const { USERAUTH_URL = 'http://localhost:3000', CLIENT_ID, CLIENT_SECRET, APP_CODE = 'charge', PORT = '4000', PUBLIC_URL = `http://localhost:${PORT}` } = process.env;
if (!CLIENT_ID || !CLIENT_SECRET) throw new Error('Set CLIENT_ID and CLIENT_SECRET. userauth shows them once, when you add the system.');
const [READ, APPROVE] = [`${APP_CODE}.fee.read`, `${APP_CODE}.fee.approve`];
const secure = PUBLIC_URL.startsWith('https:') ? '; Secure' : '';

const auth = new UserAuth({ baseUrl: USERAUTH_URL, appCode: APP_CODE, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: `${PUBLIC_URL}/sso` });
await auth.registerPermissions([
  { code: READ, description: 'See fees' },
  { code: APPROVE, description: 'Approve a fee' },
]);

const sessions = new Map(); // cookie -> { tokens, claims }
const fees = [
  { id: 1, branch: '001', amount: 1200, by: 'someone-else', approvedBy: null },
  { id: 2, branch: '101', amount: 800, by: 'someone-else', approvedBy: null },
];

const cookie = (req, name) => (req.headers.cookie ?? '').split('; ').find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const setCookie = (name, value, seconds) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (res, status, body) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'" }).end(`<!doctype html><title>Charge</title>${body}`);
const toSignIn = (res, { url, state } = auth.signInUrl()) => res.writeHead(302, { location: url, 'set-cookie': setCookie('charge_state', state, 600) }).end();

/** The signed-in user, with fresh tokens. Roles and branch changes arrive with each refresh. */
async function current(req) {
  const s = sessions.get(cookie(req, 'charge_session'));
  if (!s) return;
  if (s.claims.exp * 1000 < Date.now() + 30_000) {
    s.tokens = await auth.refresh(s.tokens.refresh_token);
    s.claims = await auth.verify(s.tokens.access_token);
  }
  return s;
}

createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  try {
    if (url.pathname === '/sso') {
      const r = await auth.callback({ code: url.searchParams.get('code'), state: url.searchParams.get('state') }, cookie(req, 'charge_state'));
      if (r.signIn) return toSignIn(res, r.signIn);
      const id = randomBytes(32).toString('base64url');
      sessions.set(id, r);
      return res.writeHead(302, { location: '/', 'set-cookie': [setCookie('charge_session', id, 36_000), setCookie('charge_state', '', 0)] }).end();
    }

    const s = await current(req);
    if (!s) return toSignIn(res);

    if (req.method === 'POST') {
      if (req.headers.origin !== PUBLIC_URL) return page(res, 403, '<p>Refused.</p>');
      if (url.pathname === '/logout') {
        await auth.logout(s.tokens.refresh_token);
        sessions.delete(cookie(req, 'charge_session'));
        return page(res, 200, '<p>You are signed out of every system.</p>');
      }
      const fee = fees.find((f) => url.pathname === `/fees/${f.id}/approve`);
      if (!fee) return page(res, 404, '<p>No such fee.</p>');
      // userauth is asked now, because the token may be 20 minutes old.
      await auth.requireNow(s.tokens.access_token, APPROVE, fee.branch);
      // Maker and approver must differ. Only the system knows who made the entry, so the system checks it.
      if (fee.by === s.claims.sub) return page(res, 403, '<p>You cannot approve your own entry.</p>');
      if (fee.approvedBy) return page(res, 409, '<p>Already approved.</p>');
      fee.approvedBy = s.claims.username;
      return res.writeHead(303, { location: '/' }).end();
    }

    const allowed = await auth.branchesFor(s.claims, READ);
    const rows = fees.filter((f) => allowed === 'ALL' || allowed.includes(f.branch));
    return page(res, 200, `<h1>Fees</h1><p>${esc(s.claims.name)}, branch ${esc(s.claims.home_branch)}</p>
      <ul>${rows.map((f) => `<li>Fee ${f.id}, branch ${esc(f.branch)}, ${f.amount}: ${f.approvedBy ? `approved by ${esc(f.approvedBy)}` : `<form method="post" action="/fees/${f.id}/approve"><button>Approve</button></form>`}</li>`).join('') || '<li>No fees in your branches.</li>'}</ul>
      <form method="post" action="/logout"><button>Sign out</button></form>`);
  } catch (e) {
    if (e instanceof UserAuthError && e.signInAgain) {
      sessions.delete(cookie(req, 'charge_session'));
      return toSignIn(res);
    }
    if (!(e instanceof UserAuthError)) console.error(e);
    return page(res, e.status ?? 500, `<p>${esc(e instanceof UserAuthError ? e.message : 'Something went wrong.')}</p>`);
  }
}).listen(Number(PORT), () => console.log(`Charge demo: ${PUBLIC_URL}`));
