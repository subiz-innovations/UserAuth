# Install and run in production

## What you need

| | Recommended |
|---|---|
| userauth | 2 servers, each with 2 CPU cores and 2 GB memory, behind a load balancer with HTTPS |
| SQL Server 2019 or later | Always On availability group, or at least full recovery with log backups |
| Redis 7 | 3 servers: one primary, two replicas, and a Sentinel on each |
| Active Directory | At least 2 domain controllers with LDAPS |
| Time | NTP on every server. Authenticator codes and tokens depend on it |

Network: users reach only the load balancer (443). userauth reaches SQL Server (1433), Redis (6379, 26379) and the domain controllers (636). Nothing else needs to reach those.

## Accounts in Active Directory

- **Read account**: an ordinary domain user without extra rights. It must be able to read the domain's lockout policy.
- **Reset account**: a second user. On the staff OUs only, delegate *Reset password*, *write lockoutTime* and *write pwdLastSet*. Leave it out if userauth should not reset passwords. Never use a domain administrator.

Export the certificate of the CA that signed the domain controllers' certificates, as PEM.

userauth reads the domain's lockout threshold and stops one attempt earlier, so failed sign-ins here cannot lock a Windows account.

## Install

```sh
cd deploy
cp userauth.env.example userauth.env
cp migrate.env.example migrate.env
mkdir secrets           # one file per secret, named in userauth.env, readable by user 1000 only
```

| File in `secrets/` | Content |
|---|---|
| `database-url` | `sqlserver://sql:1433;database=userauth;user=userauth_app;password=…;encrypt=true;trustServerCertificate=false` |
| `master-key` | `openssl rand -base64 32` |
| `redis-password`, `ldap-read-password`, `ldap-reset-password` | the passwords |
| `ad-ca.pem` | CA certificate of the domain controllers |
| `tls.crt`, `tls.key` | certificate for the public address |
| `super-1`, `super-2` | first passwords of the two super administrators, 14 characters or more |

1. A database administrator runs `create-databases.sql`:
   `sqlcmd -S sql.example.org -v MIGRATE_PASSWORD="…" APP_PASSWORD="…" -i create-databases.sql`
2. Set up Redis from `redis.conf.example` and `redis-sentinel.conf.example`.
3. `docker compose build`
4. `docker compose run --rm migrate`
5. The database administrator runs `restrict-audit.sql`. From then on not even userauth can change an audit record.
6. `docker compose up -d`, then check `https://…/readyz`.
7. Follow "The first day" in the [administrator guide](admin-guide.md), then delete `super-1` and `super-2` and their two lines.

`PUBLIC_URL` is part of every token. Choose it once.

**The master key** encrypts authenticator secrets and signing keys in the database. Without it a database backup is useless for sign-in. Keep a copy in the safe or vault, **separate** from the backups.

## Updates

```sh
docker compose build && docker compose run --rm migrate && docker compose up -d --no-deps app1
# wait until it is healthy, then
docker compose up -d --no-deps app2
```

Take a database backup first.

## Watch

| Check | Alarm when |
|---|---|
| `/healthz` on each instance | it does not answer: restart it |
| `/readyz` through the load balancer | not 200: the database or Redis is out of reach |
| Audit log, `LOGIN` with result `FAILURE` | many in a short time, or for many names from one address |
| Audit log, `REFRESH_TOKEN_REUSED` | any: a stolen token, or a mistake in a connected system |
| **Settings**, Active Directory | the last synchronisation is older than two hours |

A synchronisation that would remove more than a fifth of all users stops by itself. That usually means the wrong OU or a directory problem.

## Backup

| What | How often | Keep |
|---|---|---|
| SQL Server `userauth`, full | daily | 35 days, one copy at another site |
| SQL Server log | every 15 minutes | 7 days |
| Master key, `secrets/`, `userauth.env` | after each change | in the vault |
| Redis | not needed | everything in it lives for minutes |

Practise the restore twice a year.

## When something breaks

| What fails | What users notice | What to do |
|---|---|---|
| One userauth instance | Some requests take 3 seconds longer | Restart it |
| One domain controller | Nothing | Nothing at once |
| All domain controllers | No new sign-ins with a Windows account. People who are signed in keep working, and approvals use the state from the last contact with AD | Restore AD. To stop someone meanwhile, block them in userauth. Super administrators can still sign in |
| The Redis primary | No sign-ins for a few seconds, until a replica takes over | Bring the old server back as a replica |
| All of Redis | No new sign-ins. People who are signed in keep working | Start Redis. Its content does not matter |
| SQL Server | Nothing works, except tokens already given out, until they expire | Fail over, or restore |

### Recover on a new site

1. Restore the database: last full backup, then the logs.
2. Put back `secrets/` and `userauth.env`, with the **same** master key and `PUBLIC_URL`.
3. Start an empty Redis.
4. `docker compose run --rm migrate`, then `docker compose up -d`.
5. Check `/readyz`, sign in, open one system, make one approval.
6. Move the DNS name.

Access removed after the last backup is back again. Go through the leavers and blocked users of that period.

## Signing keys

Keys change by themselves every 90 days. A new key is published one day before it is used, so systems do not notice.

```sh
docker compose run --rm cli rotate-key        # planned, takes over after one day
docker compose run --rm cli replace-key-now   # a key has leaked: current access tokens stop working at once
```

After `replace-key-now`, systems refresh their tokens and people stay signed in.

## Emergency access

Use the sealed account `superadmin2` when no administrator can sign in. Two people open the envelope, write down why, and seal a new password afterwards. If both super administrators are lost:

```sh
docker compose run --rm cli reset-super-admin superadmin
```

It asks for a temporary password, clears the authenticator app and ends the account's sessions. It is recorded in the audit log.

## Before go-live

- [ ] Tested against your own Active Directory: sign-in, expired password, disabled account, reset
- [ ] Penetration test by someone who did not build it
- [ ] Restore practised, with the master key from the vault
- [ ] One instance, one domain controller and the Redis primary switched off, one at a time
- [ ] `superadmin2` sealed, first passwords deleted
- [ ] Alarms reach a person
