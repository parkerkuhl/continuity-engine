CREATE TABLE `timeline_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`world_id` text NOT NULL,
	`campaign_id` text,
	`position` real NOT NULL,
	`when_label` text DEFAULT '' NOT NULL,
	`title` text NOT NULL,
	`body_md` text DEFAULT '' NOT NULL,
	`entity_ids` text NOT NULL,
	`visibility` text DEFAULT 'public' NOT NULL,
	`source` text NOT NULL,
	`removed` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`world_id`) REFERENCES `worlds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `timeline_entries_world` ON `timeline_entries` (`world_id`,`campaign_id`);