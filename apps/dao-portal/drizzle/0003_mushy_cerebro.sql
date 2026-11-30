CREATE TABLE `auth_email_challenges` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`code_hash` text NOT NULL,
	`browser_hash` text NOT NULL,
	`intent` text NOT NULL,
	`actor_user_id` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT "auth_email_intent_check" CHECK("auth_email_challenges"."intent" IN ('login','link')),
	CONSTRAINT "auth_email_attempts_check" CHECK("auth_email_challenges"."attempts" >= 0 AND "auth_email_challenges"."attempts" <= 5)
);
--> statement-breakpoint
CREATE INDEX `auth_email_expiry_idx` ON `auth_email_challenges` (`expires_at`);--> statement-breakpoint
CREATE TABLE `auth_flows` (
	`state_hash` text PRIMARY KEY NOT NULL,
	`browser_hash` text NOT NULL,
	`provider` text NOT NULL,
	`nonce` text NOT NULL,
	`verifier` text NOT NULL,
	`intent` text NOT NULL,
	`actor_user_id` text,
	`expires_at` integer NOT NULL,
	CONSTRAINT "auth_flows_provider_check" CHECK("auth_flows"."provider" IN ('google','line')),
	CONSTRAINT "auth_flows_intent_check" CHECK("auth_flows"."intent" IN ('login','link'))
);
--> statement-breakpoint
CREATE INDEX `auth_flows_expiry_idx` ON `auth_flows` (`expires_at`);--> statement-breakpoint
CREATE TABLE `auth_identities` (
	`provider` text NOT NULL,
	`subject` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`provider`, `subject`),
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "auth_identities_provider_check" CHECK("auth_identities"."provider" IN ('chatgpt','email','google','line'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_identities_user_provider_uidx` ON `auth_identities` (`user_id`,`provider`);--> statement-breakpoint
CREATE TABLE `auth_rate_limits` (
	`bucket` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `auth_rate_limits_expiry_idx` ON `auth_rate_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `auth_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`method` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`user_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "auth_sessions_method_check" CHECK("auth_sessions"."method" IN ('email','google','line'))
);
--> statement-breakpoint
CREATE INDEX `auth_sessions_user_idx` ON `auth_sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `auth_sessions_expiry_idx` ON `auth_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `auth_users` (
	`user_id` text PRIMARY KEY NOT NULL,
	`email` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_users_email_uidx` ON `auth_users` (`email`);--> statement-breakpoint
-- Preserve the legacy NOT NULL login identifier without rebuilding members.
-- Legacy email values remain intact in login_key; application reads fall back
-- to them until a real nullable contact email is explicitly set.
ALTER TABLE `members` RENAME COLUMN `email` TO `login_key`;
--> statement-breakpoint
CREATE UNIQUE INDEX `members_login_key_uidx` ON `members` (`login_key`);
--> statement-breakpoint
DROP INDEX `members_email_uidx`;
--> statement-breakpoint
ALTER TABLE `members` ADD COLUMN `email` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `members_email_uidx` ON `members` (`email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_contact_email_uidx` ON `members` (COALESCE(`email`,CASE WHEN instr(`login_key`,'@')>0 THEN `login_key` END));
