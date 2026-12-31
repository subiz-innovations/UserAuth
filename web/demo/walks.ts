import { world } from './world';

export interface Step { text: string; who: string; /** done when the pretend server has seen this */ flag: string; where: string | (() => string); signedIn?: boolean }
export interface Walk { title: string; about: string; prepare?: () => void; steps: Step[] }
const pageOf = (person: string) => () => `/admin/users/${world.user(person).id}`;

export const WALKS: Walk[] = [
  { title: 'Sign in, with and without a code', about: 'Active Directory checks the password. A code from a phone is the second step.', steps: [
    { who: 'sita', where: '/', signedIn: false, flag: 'login:sita', text: 'Sign in as Sita, who works in operations. The password is enough for this account.' },
    { who: 'kiran', where: '/', signedIn: false, flag: 'mustchange:kiran', text: "Try to sign in as Kiran, whose Windows password has run out. userauth refuses and says where to change it." },
    { who: 'anita', where: '/', signedIn: false, flag: 'login:anita', text: 'Sign in as Anita, an administrator. The code comes from the phone shown below.' },
    { who: 'anita', where: pageOf('sita'), flag: 'mfa:sita', text: 'On the page of Sita, open Actions and choose Require MFA.' },
    { who: 'sita', where: '/', signedIn: false, flag: 'enrolled:sita', text: 'Sign in as Sita again. This time the account has to set up an authenticator app.' },
  ] },
  { title: 'Give a new colleague access', about: 'Nabin is new. Active Directory holds no branch, so the branch is XXX.', steps: [
    { who: 'nabin', where: '/', signedIn: false, flag: 'login:nabin', text: 'Sign in as Nabin. There are no systems to open yet.' },
    { who: 'anita', where: pageOf('nabin'), flag: 'branch:nabin', text: 'As administrator, open Actions, choose Change branch, and set 101 Lakeside branch.' },
    { who: 'anita', where: pageOf('nabin'), flag: 'grant:nabin', text: 'Choose Give access to a system, and give Charge.' },
    { who: 'anita', where: pageOf('nabin'), flag: 'role:MAKER:nabin', text: 'Choose Add a role, and give MAKER for the own branch.' },
    { who: 'nabin', where: '/', flag: 'charge:nabin', text: 'As Nabin, open Charge. It shows branch 101 only.' },
    { who: 'nabin', where: 'charge', flag: 'fee:nabin', text: 'Enter a fee. There is no Approve button, because a maker may not approve.' },
  ] },
  { title: 'A sensitive role needs two administrators', about: 'One administrator asks. A different one approves.', steps: [
    { who: 'anita', where: pageOf('gita'), flag: 'ask:ASSIGN_ROLE:gita', text: 'On the page of Gita, choose Add a role, then APPROVER, and give a reason.' },
    { who: 'bikash', where: '/admin/approvals', flag: 'approve:ASSIGN_ROLE:gita', text: 'As Bikash, the second administrator, approve the request. Anita can only withdraw it.' },
    { who: 'anita', where: pageOf('sita'), flag: 'sod', text: 'Try to give APPROVER to Sita, who is already a maker. userauth refuses, because the two roles must stay apart.' },
    { who: 'anita', where: '/admin/audit', flag: 'audit:anita', text: 'Open the audit log. It names both administrators.' },
  ] },
  { title: 'Open a system and approve in it', about: 'Charge is a pretend business system. It never sees a password.', prepare: () => world.give('gita', 'APPROVER'), steps: [
    { who: 'sita', where: '/', flag: 'charge:sita', text: 'As Sita, open Charge from My systems. No second sign-in is needed.' },
    { who: 'sita', where: 'charge', flag: 'fee:sita', text: 'Enter a fee.' },
    { who: 'gita', where: 'charge', signedIn: false, flag: 'charge:gita', text: 'Gita goes straight to the address of Charge without being signed in. Charge sends the browser to userauth and gets it back.' },
    { who: 'gita', where: 'charge', flag: 'approved:gita', text: 'Approve a fee. Charge asks userauth first whether this is allowed right now.' },
  ] },
  { title: 'Stop someone at once', about: 'Gita has Charge open when an administrator blocks the account.', prepare: () => { world.give('gita', 'APPROVER'); world.inCharge('gita'); }, steps: [
    { who: 'gita', where: 'charge', flag: 'approved:gita', text: 'As Gita, approve one fee. It works.' },
    { who: 'anita', where: pageOf('gita'), flag: 'block:gita', text: 'As administrator, open Actions and choose Block.' },
    { who: 'gita', where: 'charge', signedIn: undefined, flag: 'stopped:gita', text: 'Charge is still open in front of Gita. Try to approve the next fee: the live check refuses.' },
    { who: 'gita', where: '/', signedIn: false, flag: 'blocked:gita', text: 'Try to sign in again. The account stays out until an administrator unblocks it.' },
  ] },
  { title: 'Reset a Windows password', about: 'Two administrators, and Windows itself forces the change.', steps: [
    { who: 'anita', where: pageOf('sita'), flag: 'ask:PASSWORD_RESET:sita', text: 'On the page of Sita, open Actions and choose Reset Windows password. Give a reason.' },
    { who: 'bikash', where: '/admin/approvals', flag: 'approve:PASSWORD_RESET:sita', text: 'As Bikash, approve it.' },
    { who: 'anita', where: '/admin/approvals', flag: 'setpassword:sita', text: 'As Anita, choose Set temporary password. Any 8 characters will do here, but no real password please.' },
    { who: 'sita', where: '/', signedIn: false, flag: 'mustchange:sita', text: 'Sign in as Sita with the temporary password. userauth refuses until it is changed in Windows.' },
    { who: 'sita', where: '/', signedIn: false, flag: 'windows:sita', text: 'Press Change it in Windows, below. That stands for Ctrl+Alt+Del on the own computer.' },
    { who: 'sita', where: '/', signedIn: false, flag: 'login:sita', text: 'Sign in with the new password.' },
  ] },
  { title: 'Review who did what', about: 'For the daily look and the quarterly access review.', prepare: () => { world.bring('sita', '/'); world.bring('ramesh', '/'); }, steps: [
    { who: 'anita', where: '/admin/audit', flag: 'audit:anita', text: 'Open the audit log. Open a line with + to see the details.' },
    { who: 'anita', where: '/admin/access', flag: 'access:anita', text: 'Open the access report: who can do what, in which system and branch.' },
    { who: 'anita', where: '/admin/sessions', flag: 'revoke:sita', text: 'In Active sessions, end the session of Sita. It ends in every system.' },
  ] },
];
