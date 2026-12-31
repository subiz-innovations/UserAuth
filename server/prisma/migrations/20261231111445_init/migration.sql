BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[users] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [auth_type] VARCHAR(10) NOT NULL,
    [object_guid] VARCHAR(36),
    [username] NVARCHAR(256) NOT NULL,
    [password_hash] VARCHAR(255),
    [must_change_password] BIT NOT NULL CONSTRAINT [users_must_change_password_df] DEFAULT 0,
    [display_name] NVARCHAR(256) NOT NULL,
    [email] NVARCHAR(320),
    [status] VARCHAR(10) NOT NULL CONSTRAINT [users_status_df] DEFAULT 'ACTIVE',
    [ad_disabled] BIT NOT NULL CONSTRAINT [users_ad_disabled_df] DEFAULT 0,
    [last_sync_at] DATETIME2,
    [last_login_at] DATETIME2,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [users_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [users_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [users_username_key] UNIQUE NONCLUSTERED ([username])
);

-- CreateTable
CREATE TABLE [dbo].[user_directory_profiles] (
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [employee_id] NVARCHAR(256),
    [title] NVARCHAR(256),
    [department] NVARCHAR(256),
    [company] NVARCHAR(256),
    [phone] NVARCHAR(256),
    [mobile] NVARCHAR(256),
    [office] NVARCHAR(256),
    [manager_dn] NVARCHAR(1000),
    [raw_attributes] NVARCHAR(max) NOT NULL,
    [photo] VARBINARY(max),
    [synced_at] DATETIME2 NOT NULL,
    CONSTRAINT [user_directory_profiles_pkey] PRIMARY KEY CLUSTERED ([user_id])
);

-- CreateTable
CREATE TABLE [dbo].[system_settings] (
    [id] INT NOT NULL CONSTRAINT [system_settings_id_df] DEFAULT 1,
    [branch_source] VARCHAR(10) NOT NULL CONSTRAINT [system_settings_branch_source_df] DEFAULT 'LOCAL',
    [ad_branch_attribute] VARCHAR(128),
    [access_token_minutes] INT NOT NULL CONSTRAINT [system_settings_access_token_minutes_df] DEFAULT 20,
    [session_idle_minutes] INT NOT NULL CONSTRAINT [system_settings_session_idle_minutes_df] DEFAULT 30,
    [session_absolute_minutes] INT NOT NULL CONSTRAINT [system_settings_session_absolute_minutes_df] DEFAULT 600,
    [updated_by] NVARCHAR(256),
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [system_settings_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[branches] (
    [code] NVARCHAR(20) NOT NULL,
    [name] NVARCHAR(200) NOT NULL,
    [parent_code] NVARCHAR(20),
    [ad_value] NVARCHAR(256),
    [status] VARCHAR(10) NOT NULL CONSTRAINT [branches_status_df] DEFAULT 'ACTIVE',
    [created_at] DATETIME2 NOT NULL CONSTRAINT [branches_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [branches_pkey] PRIMARY KEY CLUSTERED ([code])
);

-- CreateTable
CREATE TABLE [dbo].[user_branches] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [branch_code] NVARCHAR(20) NOT NULL,
    [source] VARCHAR(10) NOT NULL,
    [valid_from] DATETIME2 NOT NULL CONSTRAINT [user_branches_valid_from_df] DEFAULT CURRENT_TIMESTAMP,
    [valid_to] DATETIME2,
    [assigned_by] NVARCHAR(256),
    [reason] NVARCHAR(500),
    CONSTRAINT [user_branches_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[applications] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [code] VARCHAR(50) NOT NULL,
    [name] NVARCHAR(200) NOT NULL,
    [icon] VARBINARY(max),
    [launch_url] NVARCHAR(1000) NOT NULL,
    [redirect_uris] NVARCHAR(max) NOT NULL,
    [profile_fields] NVARCHAR(max) NOT NULL,
    [client_id] VARCHAR(64) NOT NULL,
    [secret_hash] VARCHAR(64) NOT NULL,
    [receive_all_modules] BIT NOT NULL CONSTRAINT [applications_receive_all_modules_df] DEFAULT 0,
    [approval_levels] INT NOT NULL CONSTRAINT [applications_approval_levels_df] DEFAULT 3,
    [display_order] INT NOT NULL CONSTRAINT [applications_display_order_df] DEFAULT 0,
    [status] VARCHAR(10) NOT NULL CONSTRAINT [applications_status_df] DEFAULT 'ACTIVE',
    [created_at] DATETIME2 NOT NULL CONSTRAINT [applications_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [applications_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [applications_code_key] UNIQUE NONCLUSTERED ([code]),
    CONSTRAINT [applications_client_id_key] UNIQUE NONCLUSTERED ([client_id])
);

-- CreateTable
CREATE TABLE [dbo].[roles] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [app_id] UNIQUEIDENTIFIER,
    [code] VARCHAR(50) NOT NULL,
    [name] NVARCHAR(200) NOT NULL,
    [description] NVARCHAR(500),
    [is_default] BIT NOT NULL CONSTRAINT [roles_is_default_df] DEFAULT 0,
    [sensitive] BIT NOT NULL CONSTRAINT [roles_sensitive_df] DEFAULT 0,
    [status] VARCHAR(10) NOT NULL CONSTRAINT [roles_status_df] DEFAULT 'ACTIVE',
    CONSTRAINT [roles_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [roles_app_id_code_key] UNIQUE NONCLUSTERED ([app_id],[code])
);

-- CreateTable
CREATE TABLE [dbo].[permissions] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [app_id] UNIQUEIDENTIFIER NOT NULL,
    [code] VARCHAR(150) NOT NULL,
    [description] NVARCHAR(500),
    [status] VARCHAR(10) NOT NULL CONSTRAINT [permissions_status_df] DEFAULT 'ACTIVE',
    CONSTRAINT [permissions_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [permissions_app_id_code_key] UNIQUE NONCLUSTERED ([app_id],[code])
);

-- CreateTable
CREATE TABLE [dbo].[role_permissions] (
    [role_id] UNIQUEIDENTIFIER NOT NULL,
    [permission_id] UNIQUEIDENTIFIER NOT NULL,
    CONSTRAINT [role_permissions_pkey] PRIMARY KEY CLUSTERED ([role_id],[permission_id])
);

-- CreateTable
CREATE TABLE [dbo].[user_roles] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [role_id] UNIQUEIDENTIFIER NOT NULL,
    [scope] VARCHAR(20) NOT NULL CONSTRAINT [user_roles_scope_df] DEFAULT 'OWN_BRANCH',
    [valid_from] DATETIME2,
    [valid_to] DATETIME2,
    [granted_by] NVARCHAR(256),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [user_roles_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [user_roles_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [user_roles_user_id_role_id_key] UNIQUE NONCLUSTERED ([user_id],[role_id])
);

-- CreateTable
CREATE TABLE [dbo].[user_applications] (
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [app_id] UNIQUEIDENTIFIER NOT NULL,
    [status] VARCHAR(10) NOT NULL CONSTRAINT [user_applications_status_df] DEFAULT 'ACTIVE',
    [granted_by] NVARCHAR(256),
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [user_applications_pkey] PRIMARY KEY CLUSTERED ([user_id],[app_id])
);

-- CreateTable
CREATE TABLE [dbo].[sod_rules] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [app_id] UNIQUEIDENTIFIER NOT NULL,
    [role_a] UNIQUEIDENTIFIER NOT NULL,
    [role_b] UNIQUEIDENTIFIER NOT NULL,
    CONSTRAINT [sod_rules_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [sod_rules_role_a_role_b_key] UNIQUE NONCLUSTERED ([role_a],[role_b])
);

-- CreateTable
CREATE TABLE [dbo].[user_mfa] (
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [required] BIT NOT NULL CONSTRAINT [user_mfa_required_df] DEFAULT 0,
    [secret_encrypted] VARCHAR(500),
    [enrolled_at] DATETIME2,
    [recovery_code_hashes] NVARCHAR(2000) NOT NULL CONSTRAINT [user_mfa_recovery_code_hashes_df] DEFAULT '[]',
    [last_used_step] INT NOT NULL CONSTRAINT [user_mfa_last_used_step_df] DEFAULT 0,
    CONSTRAINT [user_mfa_pkey] PRIMARY KEY CLUSTERED ([user_id])
);

-- CreateTable
CREATE TABLE [dbo].[sessions] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [kind] VARCHAR(5) NOT NULL,
    [token_hash] VARCHAR(64),
    [amr] VARCHAR(50) NOT NULL,
    [ip] VARCHAR(64),
    [user_agent] NVARCHAR(400),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [sessions_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [last_activity_at] DATETIME2 NOT NULL CONSTRAINT [sessions_last_activity_at_df] DEFAULT CURRENT_TIMESTAMP,
    [expires_at] DATETIME2 NOT NULL,
    [revoked_at] DATETIME2,
    [revoke_reason] NVARCHAR(200),
    CONSTRAINT [sessions_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[refresh_tokens] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [token_hash] VARCHAR(64) NOT NULL,
    [chain_id] UNIQUEIDENTIFIER NOT NULL,
    [session_id] UNIQUEIDENTIFIER NOT NULL,
    [app_id] UNIQUEIDENTIFIER NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [refresh_tokens_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [expires_at] DATETIME2 NOT NULL,
    [used_at] DATETIME2,
    [revoked_at] DATETIME2,
    CONSTRAINT [refresh_tokens_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [refresh_tokens_token_hash_key] UNIQUE NONCLUSTERED ([token_hash])
);

-- CreateTable
CREATE TABLE [dbo].[signing_keys] (
    [kid] VARCHAR(64) NOT NULL,
    [jwk_encrypted] VARCHAR(max) NOT NULL,
    [status] VARCHAR(10) NOT NULL,
    [changed_at] DATETIME2 NOT NULL CONSTRAINT [signing_keys_changed_at_df] DEFAULT CURRENT_TIMESTAMP,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [signing_keys_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [signing_keys_pkey] PRIMARY KEY CLUSTERED ([kid])
);

-- CreateTable
CREATE TABLE [dbo].[notifications] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [message] NVARCHAR(1000) NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [notifications_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [read_at] DATETIME2,
    CONSTRAINT [notifications_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[change_requests] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [type] VARCHAR(30) NOT NULL,
    [target_user_id] UNIQUEIDENTIFIER NOT NULL,
    [payload] NVARCHAR(max) NOT NULL,
    [summary] NVARCHAR(500) NOT NULL,
    [reason] NVARCHAR(500) NOT NULL,
    [status] VARCHAR(10) NOT NULL CONSTRAINT [change_requests_status_df] DEFAULT 'PENDING',
    [requested_by] UNIQUEIDENTIFIER NOT NULL,
    [requester] NVARCHAR(256) NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [change_requests_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [expires_at] DATETIME2 NOT NULL,
    [decided_by] UNIQUEIDENTIFIER,
    [decider] NVARCHAR(256),
    [decided_at] DATETIME2,
    [decision_note] NVARCHAR(500),
    CONSTRAINT [change_requests_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[audit_log] (
    [id] BIGINT NOT NULL IDENTITY(1,1),
    [time] DATETIME2 NOT NULL CONSTRAINT [audit_log_time_df] DEFAULT CURRENT_TIMESTAMP,
    [actor_id] VARCHAR(64),
    [actor] NVARCHAR(256) NOT NULL,
    [action] VARCHAR(60) NOT NULL,
    [target_id] NVARCHAR(64),
    [target] NVARCHAR(400),
    [ip] VARCHAR(64),
    [result] VARCHAR(10) NOT NULL,
    [detail] NVARCHAR(max),
    CONSTRAINT [audit_log_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [users_display_name_idx] ON [dbo].[users]([display_name]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [user_branches_user_id_valid_to_idx] ON [dbo].[user_branches]([user_id], [valid_to]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [user_branches_branch_code_idx] ON [dbo].[user_branches]([branch_code]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [user_applications_app_id_idx] ON [dbo].[user_applications]([app_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [sessions_user_id_revoked_at_idx] ON [dbo].[sessions]([user_id], [revoked_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [sessions_expires_at_idx] ON [dbo].[sessions]([expires_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [refresh_tokens_chain_id_idx] ON [dbo].[refresh_tokens]([chain_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [refresh_tokens_session_id_idx] ON [dbo].[refresh_tokens]([session_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [notifications_user_id_read_at_idx] ON [dbo].[notifications]([user_id], [read_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [change_requests_status_created_at_idx] ON [dbo].[change_requests]([status], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [audit_log_time_idx] ON [dbo].[audit_log]([time]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [audit_log_action_time_idx] ON [dbo].[audit_log]([action], [time]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [audit_log_target_id_time_idx] ON [dbo].[audit_log]([target_id], [time]);

-- AddForeignKey
ALTER TABLE [dbo].[user_directory_profiles] ADD CONSTRAINT [user_directory_profiles_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[branches] ADD CONSTRAINT [branches_parent_code_fkey] FOREIGN KEY ([parent_code]) REFERENCES [dbo].[branches]([code]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[user_branches] ADD CONSTRAINT [user_branches_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[user_branches] ADD CONSTRAINT [user_branches_branch_code_fkey] FOREIGN KEY ([branch_code]) REFERENCES [dbo].[branches]([code]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[roles] ADD CONSTRAINT [roles_app_id_fkey] FOREIGN KEY ([app_id]) REFERENCES [dbo].[applications]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[permissions] ADD CONSTRAINT [permissions_app_id_fkey] FOREIGN KEY ([app_id]) REFERENCES [dbo].[applications]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[role_permissions] ADD CONSTRAINT [role_permissions_role_id_fkey] FOREIGN KEY ([role_id]) REFERENCES [dbo].[roles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[role_permissions] ADD CONSTRAINT [role_permissions_permission_id_fkey] FOREIGN KEY ([permission_id]) REFERENCES [dbo].[permissions]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[user_roles] ADD CONSTRAINT [user_roles_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[user_roles] ADD CONSTRAINT [user_roles_role_id_fkey] FOREIGN KEY ([role_id]) REFERENCES [dbo].[roles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[user_applications] ADD CONSTRAINT [user_applications_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[user_applications] ADD CONSTRAINT [user_applications_app_id_fkey] FOREIGN KEY ([app_id]) REFERENCES [dbo].[applications]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[sod_rules] ADD CONSTRAINT [sod_rules_app_id_fkey] FOREIGN KEY ([app_id]) REFERENCES [dbo].[applications]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[sod_rules] ADD CONSTRAINT [sod_rules_role_a_fkey] FOREIGN KEY ([role_a]) REFERENCES [dbo].[roles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[sod_rules] ADD CONSTRAINT [sod_rules_role_b_fkey] FOREIGN KEY ([role_b]) REFERENCES [dbo].[roles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[user_mfa] ADD CONSTRAINT [user_mfa_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[sessions] ADD CONSTRAINT [sessions_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[refresh_tokens] ADD CONSTRAINT [refresh_tokens_session_id_fkey] FOREIGN KEY ([session_id]) REFERENCES [dbo].[sessions]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[notifications] ADD CONSTRAINT [notifications_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Rules that Prisma's schema language cannot express.
CREATE UNIQUE NONCLUSTERED INDEX [users_object_guid_uq] ON [dbo].[users]([object_guid]) WHERE [object_guid] IS NOT NULL;
CREATE UNIQUE NONCLUSTERED INDEX [sessions_token_hash_uq] ON [dbo].[sessions]([token_hash]) WHERE [token_hash] IS NOT NULL;
-- One open branch per user.
CREATE UNIQUE NONCLUSTERED INDEX [user_branches_one_open_uq] ON [dbo].[user_branches]([user_id]) WHERE [valid_to] IS NULL;
-- Only one key signs at a time.
CREATE UNIQUE NONCLUSTERED INDEX [signing_keys_one_active_uq] ON [dbo].[signing_keys]([status]) WHERE [status] = 'ACTIVE';

ALTER TABLE [dbo].[system_settings] ADD CONSTRAINT [system_settings_single_row_ck] CHECK ([id] = 1);
ALTER TABLE [dbo].[users] ADD CONSTRAINT [users_auth_type_ck] CHECK (([auth_type] = 'AD' AND [object_guid] IS NOT NULL AND [password_hash] IS NULL) OR ([auth_type] = 'LOCAL' AND [password_hash] IS NOT NULL));
ALTER TABLE [dbo].[user_roles] ADD CONSTRAINT [user_roles_scope_ck] CHECK ([scope] IN ('OWN_BRANCH', 'BRANCH_AND_CHILDREN', 'ALL'));
ALTER TABLE [dbo].[change_requests] ADD CONSTRAINT [change_requests_two_people_ck] CHECK ([status] NOT IN ('APPROVED', 'DONE') OR ([decided_by] IS NOT NULL AND [decided_by] <> [requested_by]));

-- Audit records are append-only.
EXEC('CREATE TRIGGER [dbo].[audit_log_append_only] ON [dbo].[audit_log] INSTEAD OF UPDATE, DELETE AS
BEGIN
  SET NOCOUNT ON;
  THROW 51000, ''audit_log is append-only'', 1;
END');

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
