-- No implicit access, including for owners. The permission editor manages
-- explicit user grants through the existing user_permissions table.
INSERT OR IGNORE INTO permissions (id, key, name, description, category, created_at)
VALUES ('perm_codex_access', 'codex.access', 'OpenAI Codex SSO',
        'Sign in to OpenAI with a verified ChemVault mailbox. Requires an individual grant.',
        'feature', CURRENT_TIMESTAMP);

-- One fixed SP. The request ID remains reserved beyond the full clock-skew
-- window. A successful confirmation immediately erases the opaque RelayState.
CREATE TABLE IF NOT EXISTS saml_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  flow_hash TEXT NOT NULL UNIQUE,
  relay_state TEXT,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_saml_requests_expires ON saml_requests(expires_at);

-- A sign-in grant belongs to the verified mailbox and Mail principal the
-- administrator approved. Reassignment requires a new grant. A routine sync
-- of the same values must leave the grant (and any explicit denial) intact.
CREATE TRIGGER IF NOT EXISTS codex_revoke_mailbox_change
AFTER UPDATE OF user_id, mail_address, mail_status ON mail_accounts
WHEN OLD.mail_status != 'deleted' AND (
  OLD.user_id != NEW.user_id OR OLD.mail_address != NEW.mail_address OR NEW.mail_status = 'deleted'
)
BEGIN
  DELETE FROM user_permissions
   WHERE user_id = OLD.user_id AND permission_key = 'codex.access' AND effect = 'allow';
END;

CREATE TRIGGER IF NOT EXISTS codex_revoke_mailbox_delete
AFTER DELETE ON mail_accounts
WHEN OLD.mail_status != 'deleted'
BEGIN
  DELETE FROM user_permissions
   WHERE user_id = OLD.user_id AND permission_key = 'codex.access' AND effect = 'allow';
END;

CREATE TRIGGER IF NOT EXISTS codex_revoke_mail_identity_change
AFTER UPDATE OF user_id, provider, provider_email, provider_user_id ON external_identities
WHEN OLD.provider = 'chemvault_mail' AND (
  OLD.user_id != NEW.user_id OR OLD.provider != NEW.provider OR
  OLD.provider_email != NEW.provider_email OR OLD.provider_user_id IS NOT NEW.provider_user_id
) AND EXISTS (
  SELECT 1 FROM mail_accounts
   WHERE user_id = OLD.user_id AND mail_address = OLD.provider_email AND mail_status != 'deleted'
)
BEGIN
  DELETE FROM user_permissions
   WHERE user_id = OLD.user_id AND permission_key = 'codex.access' AND effect = 'allow';
END;

CREATE TRIGGER IF NOT EXISTS codex_revoke_mail_identity_delete
AFTER DELETE ON external_identities
WHEN OLD.provider = 'chemvault_mail' AND EXISTS (
  SELECT 1 FROM mail_accounts
   WHERE user_id = OLD.user_id AND mail_address = OLD.provider_email AND mail_status != 'deleted'
)
BEGIN
  DELETE FROM user_permissions
   WHERE user_id = OLD.user_id AND permission_key = 'codex.access' AND effect = 'allow';
END;
