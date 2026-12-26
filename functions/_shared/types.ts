export type UserRole = "free" | "pro" | "admin";
export type UserStatus = "active" | "suspended" | "deletion_pending" | "disabled" | "deleted";
export type SystemRole = "user" | "staff" | "service_admin" | "admin" | "super_admin" | "owner";
export type UserSource = "local" | "mail_system" | "admin_created" | string;
export type GlobalStatus = UserStatus | string;
export type PermissionEffect = "allow" | "deny";
export type AccessStatus = "active" | "disabled" | "suspended";
export type MailRole = "mailbox_user" | "mailbox_admin" | "mailbox_super";
export type MailStatus = "active" | "disabled" | "suspended" | "deleted";

export interface Env {
  DB: D1Database;
  AVATARS?: R2Bucket;
  COOKIE_NAME?: string;
  COOKIE_DOMAIN?: string;
  JWT_SECRET?: string;
  SAML_OPENAI_ENABLED?: string;
  SAML_OPENAI_ACS_URL?: string;
  SAML_OPENAI_SP_ENTITY_ID?: string;
  SAML_OPENAI_SP_CERTIFICATE?: string;
  SAML_OPENAI_EMAIL_ATTRIBUTE?: string;
  SAML_IDP_CERTIFICATE?: string;
  SAML_IDP_PRIVATE_KEY?: string;
  MAIL_SYSTEM_SYNC_SECRET?: string;
  MAIL_SYSTEM_SSO_SECRET?: string;
  MAIL_SYSTEM_SSO_URL?: string;
  MAIL_SYSTEM_PASSWORD_VERIFY_URL?: string;
  MAIL_APPLICATION_FROM?: string;
  MAIL_APPLICATION_TO?: string;
  CLOUDFLARE_EMAIL_ACCOUNT_ID?: string;
  CLOUDFLARE_EMAIL_API_TOKEN?: string;
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  APPLE_REDIRECT_URI?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  MICROSOFT_TENANT_ID?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  AUTH_SECRET?: string;
  AUTH_URL?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_EXPECTED_HOSTNAME?: string;
  LIFECYCLE_SERVICE_SECRET?: string;
  LIFECYCLE_RECONCILE_SECRET?: string;
  BILLING_SERVICE_SECRET?: string;
  LIFECYCLE_REQUIRED_SERVICES?: string;
  BILLING_LIFECYCLE_URL?: string;
  FILES_LIFECYCLE_URL?: string;
  LAB_LIFECYCLE_URL?: string;
  NOTIFICATIONS_LIFECYCLE_URL?: string;
  MAIL_LIFECYCLE_URL?: string;
  EXTRACT_LIFECYCLE_URL?: string;
  NODE_ENV?: string;
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  avatar_url: string | null;
  institution: string | null;
  field_of_interest: string | null;
  bio: string | null;
  website: string | null;
  role: UserRole;
  system_role: SystemRole;
  source: UserSource;
  global_status: GlobalStatus;
  status: UserStatus;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  institution: string | null;
  fieldOfInterest: string | null;
  bio: string | null;
  website: string | null;
  role: UserRole;
  systemRole: SystemRole;
  source: UserSource;
  globalStatus: GlobalStatus;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  permissions?: string[];
  services?: string[];
  pages?: string[];
  mailAccount?: PublicMailAccount | null;
}

export interface AuthContext {
  user: UserRow;
  sessionId: string;
  tokenHash: string;
}

export interface PermissionDefinition {
  id: string;
  key: string;
  name: string;
  description: string | null;
  category: string;
  created_at: string;
}

export interface PermissionGrant {
  key: string;
  effect: PermissionEffect;
  qtmOwnerApproved?: boolean;
}

export interface AccessGrant {
  key: string;
  status: AccessStatus | string;
}

export interface AccessSnapshot {
  rolePermissions: PermissionGrant[];
  userPermissions: PermissionGrant[];
  services: AccessGrant[];
  pages: AccessGrant[];
}

export interface MailAccountRow {
  id: string;
  user_id: string;
  mail_address: string;
  mail_display_name: string | null;
  mail_role: MailRole;
  mail_status: MailStatus;
  can_send: number;
  can_receive: number;
  can_login_mail: number;
  mailbox_quota_mb: number;
  aliases: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicMailAccount {
  id: string;
  userId: string;
  mailAddress: string;
  displayName: string | null;
  mailRole: MailRole;
  mailStatus: MailStatus;
  canSend: boolean;
  canReceive: boolean;
  canLoginMail: boolean;
  mailboxQuotaMb: number;
  aliases: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ExternalIdentityRow {
  id: string;
  user_id: string;
  provider: string;
  provider_user_id: string | null;
  provider_email: string;
  credential_hash: string | null;
  credential_salt: string | null;
  credential_algorithm: string | null;
  access_token?: string | null;
  refresh_token?: string | null;
  expires_at?: string | null;
  avatar_url?: string | null;
  metadata: string | null;
  created_at: string;
  updated_at: string;
}
