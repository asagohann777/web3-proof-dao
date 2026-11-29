CREATE TABLE `acquisition_awards` (
	`id` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`referrer_id` text,
	`joining_amount` integer NOT NULL,
	`referral_amount` integer NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	`month_key` text NOT NULL,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`referrer_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "acquisition_joining_check" CHECK("acquisition_awards"."joining_amount" IN (100,300,500)),
	CONSTRAINT "acquisition_referral_check" CHECK(("acquisition_awards"."referrer_id" IS NULL AND "acquisition_awards"."referral_amount"=0) OR ("acquisition_awards"."referrer_id" IS NOT NULL AND "acquisition_awards"."referrer_id"<>"acquisition_awards"."member_id" AND "acquisition_awards"."referral_amount"=50))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `acquisition_member_uidx` ON `acquisition_awards` (`member_id`);--> statement-breakpoint
CREATE INDEX `acquisition_referrer_idx` ON `acquisition_awards` (`referrer_id`);--> statement-breakpoint
CREATE INDEX `acquisition_month_idx` ON `acquisition_awards` (`month_key`);--> statement-breakpoint
ALTER TABLE `members` ADD `registration_number` integer;--> statement-breakpoint
ALTER TABLE `members` ADD `joining_amount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `referral_code` text;--> statement-breakpoint
ALTER TABLE `members` ADD `referrer_id` text REFERENCES members(id);--> statement-breakpoint
CREATE UNIQUE INDEX `members_registration_uidx` ON `members` (`registration_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `members_referral_uidx` ON `members` (`referral_code`);--> statement-breakpoint
-- Preserve existing verification order and balances. This reserves rights but issues no rewards.
WITH ranked AS MATERIALIZED (
  SELECT id, ROW_NUMBER() OVER (ORDER BY verified_at,joined_at,id) AS position
  FROM members WHERE is_founder=0 AND verified_at IS NOT NULL
)
UPDATE members SET
  registration_number=(SELECT position FROM ranked WHERE ranked.id=members.id),
  joining_amount=(SELECT CASE WHEN position<=100 THEN 500 WHEN position<=1000 THEN 300 ELSE 100 END FROM ranked WHERE ranked.id=members.id),
  referral_code=lower(hex(randomblob(8)))
WHERE id IN (SELECT id FROM ranked);

--> statement-breakpoint
CREATE INDEX `members_referrer_idx` ON `members` (`referrer_id`);
