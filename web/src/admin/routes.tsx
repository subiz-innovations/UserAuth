import { Navigate, Route, Routes } from 'react-router-dom';
import type { Me } from '../api';
import { AccessReport } from './AccessReport';
import { Approvals } from './Approvals';
import { AuditLog } from './AuditLog';
import { Branches } from './Branches';
import { Overview } from './Overview';
import { SessionsPage } from './Sessions';
import { SettingsPage } from './Settings';
import { SystemPage } from './System';
import { Systems } from './Systems';
import { UserPage } from './User';
import { UsersPage } from './Users';

export default function Admin({ me }: { me: Me }) {
  return (
    <Routes>
      <Route index element={<Overview />} />
      <Route path="users" element={<UsersPage />} />
      <Route path="users/:id" element={<UserPage me={me} />} />
      <Route path="approvals" element={<Approvals me={me} />} />
      <Route path="sessions" element={<SessionsPage />} />
      <Route path="systems" element={<Systems />} />
      <Route path="systems/:id" element={<SystemPage />} />
      <Route path="branches" element={<Branches />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="audit" element={<AuditLog />} />
      <Route path="access" element={<AccessReport />} />
      <Route path="*" element={<Navigate replace to="/admin" />} />
    </Routes>
  );
}
