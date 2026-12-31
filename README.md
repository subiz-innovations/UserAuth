# UserAuth

User authentication core system. People sign in once with their Windows (Active Directory) account and open every company system from one page. Administrators decide in one place who may use which system, with which role, in which branch.

| Folder | What it is |
|---|---|
| `server/` | The service: sign-in, MFA, sessions, access rules, audit, and the API for other systems (NestJS, SQL Server, Redis) |
| `web/` | The portal: sign-in, "My systems", and administration (React, Ant Design) |
| `client/` | `@userauth/client`, the library that connects a Node.js system |
| `examples/charge-demo/` | A small complete system that uses the library |
| `deploy/` | Production files: load balancer, containers, database logins, Redis |
| `dev/` | Services for development, including a throw-away Active Directory |

## Documents

- [Connect a system](docs/integration.md), with the [API description](docs/openapi.yaml)
- [Install and run in production](docs/operations.md): setup, backup, recovery, key rotation
- [Administrator guide](docs/admin-guide.md): daily work, and who may do what

## Run it on your computer

You need Node.js 22.12 or later and Docker.

```sh
docker compose -f dev/docker-compose.yml up -d     # SQL Server, Redis, test directory
npm ci
npm run build
cp server/.env.example server/.env                 # then fill it in, see below
npm run migrate:deploy -w server
npm start -w server                                # http://localhost:3000
```

For the development services, set these in `server/.env`:

```sh
DATABASE_URL="sqlserver://localhost:14330;database=userauth;user=sa;password=Dev-Passw0rd!;encrypt=true;trustServerCertificate=true"
MIGRATION_DATABASE_URL="sqlserver://localhost:14330;database=userauth;user=sa;password=Dev-Passw0rd!;encrypt=true;trustServerCertificate=true"
REDIS_URL=redis://localhost:6390
MASTER_KEY=                       # openssl rand -base64 32
SUPER_ADMIN_INITIAL_PASSWORD=     # at least 14 characters
SUPER_ADMIN_2_INITIAL_PASSWORD=
LDAP_URLS=ldaps://localhost:6361
LDAP_CA_FILE=../certs/ad-ca.pem
LDAP_BIND_DN=CN=svc-userauth-read,OU=Service,DC=example,DC=test
LDAP_BIND_PASSWORD=Svc-Read-1234!
LDAP_RESET_BIND_DN=CN=svc-userauth-reset,OU=Service,DC=example,DC=test
LDAP_RESET_BIND_PASSWORD=Svc-Reset-1234!
LDAP_SEARCH_BASES=OU=Staff,DC=example,DC=test
```

Test users such as `maker` and `checker` have the password `Passw0rd!23`. These passwords exist only in the throw-away test directory.

## Try the process without a server

`npm run demo -w web` builds `web/dist-demo/userauth-process-demo.html`: one file with the real portal screens, a pretend server and seven guided processes. Open it with a double click. It uses made-up people and shows how the system works; it is not a test of the real server. `npm run demo:check -w web` walks through every process in a browser.

## Tests

```sh
npm test             # server and client library, against the real SQL Server, Redis and test directory
npm run test:e2e     # the portal in a browser (first time: npx playwright install chromium)
```

Both use the database `userauth_test`, which they empty first. Do not run them at the same time.
