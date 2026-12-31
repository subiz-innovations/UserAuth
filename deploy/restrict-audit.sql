-- Run as a DBA after the first migration: the application login cannot alter audit records.
USE userauth;
GO
DENY UPDATE, DELETE ON dbo.audit_log TO userauth_app;
GO
