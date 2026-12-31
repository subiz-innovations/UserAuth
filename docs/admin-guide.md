# Administrator guide

## Who may do what

| | Staff | Administrator | Super administrator |
|---|:-:|:-:|:-:|
| Sign in, open own systems, see own profile | yes | yes | yes |
| See users, sessions, audit log and reports | | yes | yes |
| Block a user, end sessions, set a branch, require MFA | | yes | yes |
| Give a system or an ordinary role | | yes | yes |
| Give a role marked "needs two administrators" | | two people | two people |
| Reset a Windows password | | two people | two people |
| Add systems, roles, branches; change settings | | yes | yes |
| Make someone an administrator | | approve only | two people |
| Remove an administrator | | | yes |

Nobody can change their own access, and nobody can approve a request they made or a request about themselves. Administrators must use the authenticator app.

## The first day

1. Sign in as `superadmin`, choose a new password, and set up the authenticator app.
2. Do the same with `superadmin2`, on a different phone, together with a second person.
3. The people who will be administrators sign in once, so that userauth knows them.
4. As `superadmin`: open the user, **Actions**, make administrator. As `superadmin2`: **Approvals**, approve. Do this for at least two people.
5. Seal the password and recovery codes of `superadmin2` in an envelope in the safe. From now on administrators work with their own accounts.
6. Add the branches, by hand or with **Import CSV**. In **Settings**, choose whether a user's branch comes from Active Directory. You see the effect on every user before you apply it.
7. Add the systems and their roles, then give people access.

## Daily work

**A new colleague.** They exist after the next synchronisation (every 30 minutes) or their first sign-in. Open the user, choose **Give access to a system**, then add a role. If they show "No branch", set one; until then they see no branch data.

**Someone moves to another branch.** If the branch comes from AD, change it in AD. Otherwise use **Actions** on the user. If AD holds no usable value, you can set the branch here. It counts from the next token, and at once for approvals.

**Someone leaves.** Disable the account in Active Directory. Access stops with the next check. If it cannot wait, **Block** the user in userauth: that ends every session at once.

**Forgotten password.** Ask for a reset with a reason. A second administrator approves. Then you set a temporary password, and Windows asks the user for a new one. userauth shows a warning if the AD account is marked "password never expires", because Windows then does not ask. First check who you are talking to: call the person back on a known number.

**Lost phone.** Use **Actions**, reset MFA. An administrator who has just reset someone's MFA cannot also reset that person's password within 24 hours. Another administrator must do it.

**Password must be changed.** Users change it in Windows (Ctrl+Alt+Del, Change a password). userauth refuses the sign-in until then and says why.

## Roles

A role is a set of permissions in one system. Each new system can start with Maker, Checker, Approver, Viewer and Application admin.

**Needs two administrators.** Mark every role that can approve money or change access. The Approver role has the mark from the start, and the mark cannot be removed. The rule follows the mark, not the permission: if you put an approval permission in an unmarked role, one administrator can give it away alone. Look for this in every access review.

**Roles that must stay apart.** Add pairs such as Maker and Approver. Nobody can then hold both.

**Applies to.** Own branch, own branch and those below, or all branches. Choose the smallest that works.

**Dates.** A role can have an end date, for example while covering for a colleague.

## Regular checks

- Daily: **Overview**. Requests waiting, users without a branch, unusual numbers of failed sign-ins.
- Every quarter: **Access report**, exported as CSV. Each department head confirms their people.
- Every year: open the envelope of `superadmin2` with two people, sign in, change the password, seal it again.
