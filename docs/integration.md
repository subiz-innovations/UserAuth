# Connect a system to userauth

Your system never stores passwords, users or roles. It sends people to userauth, gets a signed token back, and reads from it who the user is and what they may do.

## 1. Ask an administrator to add the system

In the portal: **Systems and roles**, **Add system**. Agree on:

- a **code**, for example `charge`. It never changes, and every permission starts with it.
- the **redirect address**, for example `https://charge.company.local/sso`. It must match letter for letter.
- the **fields** your system may see, such as e-mail or department. Ask only for what you use.

The administrator gives you a client ID and a client secret. The secret is shown once. Keep it on your server, never in a browser or in git.

## 2. Sign people in

```
Browser            Your system                    userauth
   | open page         |                              |
   |------------------>| no session                   |
   |<-- redirect to /sso?client_id&redirect_uri&state |
   |------------------------------------------------->| signs in, if not yet signed in
   |<-- redirect to your address ?code&state ---------|
   |------------------>| POST /api/v1/auth/exchange ->|
   |                   |<-- access + refresh token ---|
   |<-- your own session cookie                       |
```

The code works once, for 45 seconds, and only with your client secret.

With Node.js, use the library in `client/`:

```js
import { UserAuth } from '@userauth/client';

const auth = new UserAuth({
  baseUrl: 'https://userauth.company.local',
  appCode: 'charge',
  clientId: process.env.CLIENT_ID,
  clientSecret: process.env.CLIENT_SECRET,
  redirectUri: 'https://charge.company.local/sso',
});

// GET /sso
const r = await auth.callback({ code, state }, stateFromCookie);
if (r.signIn) { /* keep r.signIn.state in an HttpOnly cookie, redirect to r.signIn.url */ }
else { /* start your own session with r.tokens and r.claims */ }
```

[`examples/charge-demo/server.js`](../examples/charge-demo/server.js) is a complete system in one file. Start from it.

**Always check `state`.** Without it, someone can send a colleague a prepared link that signs them in to the wrong account. A click on the dashboard arrives without a state from your system, so the library sends the browser round once more. The user does not notice.

## 3. Know the user

The access token is a JWT signed with RS256. Check the signature with the keys at `/.well-known/jwks.json`, the issuer (the public address of userauth), the audience (your system's code), the type (`at+jwt`) and the expiry. The library's `verify` does all of it.

```json
{
  "sub": "0b9f…", "username": "ram", "name": "Ram Thapa", "department": "Operations",
  "home_branch": "101", "branches": ["101"], "global_roles": ["STAFF"],
  "modules": {
    "charge": {
      "roles": ["MAKER"],
      "permissions": ["charge.fee.create"],
      "scope": { "MAKER": "OWN_BRANCH" },
      "permission_scope": { "charge.fee.create": "OWN_BRANCH" }
    }
  },
  "sid": "5d1c…", "amr": ["pwd", "otp"], "exp": 1767200000
}
```

- Use **`sub`** as the key of a user in your database. A username can change.
- Check **permissions**, not role names. Administrators can then create new roles without a change in your code.
- `amr` contains `otp` if the user confirmed the sign-in with an authenticator app.

## 4. Respect the branch

| `permission_scope` | The user may work with |
|---|---|
| `OWN_BRANCH` | their own branch |
| `BRANCH_AND_CHILDREN` | their branch and those below it |
| `ALL` | every branch |

A user whose branch is `XXX` has none yet. `branches` is then empty, and they see **no** branch data, even with `ALL`.

```js
const branches = await auth.branchesFor(claims, 'charge.fee.read');   // 'ALL' or a list: filter your query with it
await auth.can(claims, 'charge.fee.create', '101');                   // one record
```

## 5. Ask again before anything that cannot be undone

A token can be 20 minutes old. Before an approval, a payment or a deletion, ask userauth:

```js
await auth.requireNow(accessToken, 'charge.fee.approve', fee.branch);   // throws unless the answer is yes, now
```

It looks at the session, the account in Active Directory, the role and the branch as they are at this moment. (If every domain controller is down, it uses the last known state of the account.) If userauth does not answer, do **not** approve.

Your system must still make sure that nobody approves their own entry. Only your system knows who made it.

## 6. Keep the session going

Access tokens last 20 minutes by default. `refresh` returns a new pair of tokens; store **both**. Role and branch changes arrive with it.

- A refresh token works **once**. Using it again ends the chain and is recorded as a possible theft. The library lets parallel requests in one process share a refresh. If your system runs on several servers, also take a lock per session (for example in Redis) and read the stored tokens again once you have it.
- Refresh when the user does something, not on a timer. userauth ends sessions without activity, and a timer would keep them alive for ever.
- When `refresh` fails with 401, end your session and send the user to sign in.

There is one session for all systems. `logout` ends it everywhere, so call the button "Sign out of all systems".

## 7. Register your permissions

```js
await auth.registerPermissions([{ code: 'charge.fee.approve', description: 'Approve a fee' }]);
```

Do it when your system starts. It adds and describes permissions, and never removes one.

## Errors

Every error looks like `{ "error": "invalid_grant", "message": "The session has ended. Sign in again." }`. Decide by `error`. The message may be shown to users.

| Status and code | Meaning | What to do |
|---|---|---|
| 401 `invalid_code`, `invalid_grant`, `invalid_token`, `session_ended` | The code or session is over | Send the user to sign in |
| 401 `invalid_client` | Wrong client ID or secret | Check your settings |
| 401 `invalid_credentials` | Wrong username or password (your own form) | Show the message |
| 403 `password_change_required` | The password must be changed in Windows first | Show the message |
| 403 `mfa_enrollment_required` | The user must set up the authenticator app in the portal | Send them to `url` in the answer |
| 403 `no_application_access`, `account_blocked` | No access | Show the message |
| 429 `too_many_attempts` | Too many failed attempts | Show the message, do not repeat |
| 503 `temporarily_unavailable` | Something behind userauth is down | Try again later. Never treat it as a yes |

## Before you go live

- [ ] The client secret comes from a vault or a protected file
- [ ] `state` is checked, and your session cookie is `HttpOnly`, `Secure` and `SameSite=Lax`
- [ ] Your server log does not contain the `code` from the address
- [ ] Every list and every single record is filtered by branch, on the server
- [ ] Every approval uses the live check, and refuses the maker's own entry
- [ ] A user with branch `XXX` sees no data
- [ ] Ending the user's session in the portal stops their next approval at once
