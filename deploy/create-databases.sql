-- Run once per server as a DBA. Replace the passwords. DEV: also creates the shadow database Prisma needs for `migrate dev`.
IF DB_ID('userauth') IS NULL CREATE DATABASE userauth;
GO
ALTER DATABASE userauth SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;
GO
CREATE LOGIN userauth_migrate WITH PASSWORD = '$(MIGRATE_PASSWORD)';
CREATE LOGIN userauth_app WITH PASSWORD = '$(APP_PASSWORD)';
GO
USE userauth;
GO
CREATE USER userauth_migrate FOR LOGIN userauth_migrate;
ALTER ROLE db_ddladmin ADD MEMBER userauth_migrate;
ALTER ROLE db_datareader ADD MEMBER userauth_migrate;
ALTER ROLE db_datawriter ADD MEMBER userauth_migrate;
-- The application login reads and writes data. It cannot change the schema.
CREATE USER userauth_app FOR LOGIN userauth_app;
ALTER ROLE db_datareader ADD MEMBER userauth_app;
ALTER ROLE db_datawriter ADD MEMBER userauth_app;
GO
