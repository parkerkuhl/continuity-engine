CREATE TABLE `voice_passages` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`body_md` text NOT NULL,
	`scene_id` text,
	`pinned` integer DEFAULT false NOT NULL,
	`retired` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `voice_passages_campaign` ON `voice_passages` (`campaign_id`);--> statement-breakpoint
ALTER TABLE `chapters` ADD `recap_md` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `chapters` ADD `recap_status` text DEFAULT 'none' NOT NULL;