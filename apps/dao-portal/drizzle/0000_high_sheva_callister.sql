CREATE TABLE `activity` (
	`id` text PRIMARY KEY NOT NULL,
	`action` text NOT NULL,
	`actor_id` text NOT NULL,
	`summary` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `activity_created_idx` ON `activity` (`created_at`);--> statement-breakpoint
CREATE TABLE `contributions` (
	`id` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`category` text NOT NULL,
	`status` text DEFAULT 'submitted' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "contributions_status_check" CHECK("contributions"."status" IN ('submitted','recognized'))
);
--> statement-breakpoint
CREATE INDEX `contributions_created_idx` ON `contributions` (`created_at`);--> statement-breakpoint
CREATE TABLE `electorate` (
	`proposal_id` text NOT NULL,
	`member_id` text NOT NULL,
	PRIMARY KEY(`proposal_id`, `member_id`),
	FOREIGN KEY (`proposal_id`) REFERENCES `proposals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`category` text NOT NULL,
	`amount` integer NOT NULL,
	`description` text NOT NULL,
	`spent_at` text NOT NULL,
	`created_at` text NOT NULL,
	`actor_id` text NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "expenses_category_check" CHECK("expenses"."category" IN ('setup','review','operation','reserve')),
	CONSTRAINT "expenses_amount_check" CHECK("expenses"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE `ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`member_id` text NOT NULL,
	`contribution_id` text NOT NULL,
	`amount` integer NOT NULL,
	`reason` text NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	`month_key` text NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contribution_id`) REFERENCES `contributions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "ledger_amount_check" CHECK("ledger"."amount" > 0 AND "ledger"."amount" <= 100000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_contribution_uidx` ON `ledger` (`contribution_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_request_uidx` ON `ledger` (`request_id`);--> statement-breakpoint
CREATE INDEX `ledger_member_idx` ON `ledger` (`member_id`);--> statement-breakpoint
CREATE INDEX `ledger_month_idx` ON `ledger` (`month_key`);--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`bio` text DEFAULT '' NOT NULL,
	`age_band` text NOT NULL,
	`guardian_consent_declared` integer DEFAULT false NOT NULL,
	`guardian_verified` integer DEFAULT false NOT NULL,
	`is_founder` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`joined_at` text NOT NULL,
	`verified_at` text,
	CONSTRAINT "members_status_check" CHECK("members"."status" IN ('pending','active','suspended')),
	CONSTRAINT "members_age_check" CHECK("members"."age_band" IN ('under17','17','adult'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_user_uidx` ON `members` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `members_email_uidx` ON `members` (`email`);--> statement-breakpoint
CREATE INDEX `members_status_idx` ON `members` (`status`);--> statement-breakpoint
CREATE TABLE `proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`author_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`category` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_at` text NOT NULL,
	`opened_at` text,
	`closes_at` text,
	`open_token` text,
	`electorate_count` integer DEFAULT 0 NOT NULL,
	`decision_reason` text,
	`decided_at` text,
	FOREIGN KEY (`author_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "proposals_kind_check" CHECK("proposals"."kind" IN ('normal','major')),
	CONSTRAINT "proposals_status_check" CHECK("proposals"."status" IN ('draft','open','approved','rejected'))
);
--> statement-breakpoint
CREATE INDEX `proposals_created_idx` ON `proposals` (`created_at`);--> statement-breakpoint
CREATE TABLE `settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`launch_at` text,
	`paused` integer DEFAULT false NOT NULL,
	CONSTRAINT "settings_singleton" CHECK("settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `votes` (
	`proposal_id` text NOT NULL,
	`member_id` text NOT NULL,
	`choice` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`proposal_id`, `member_id`),
	FOREIGN KEY (`proposal_id`) REFERENCES `proposals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "votes_choice_check" CHECK("votes"."choice" IN ('yes','no','abstain'))
);
