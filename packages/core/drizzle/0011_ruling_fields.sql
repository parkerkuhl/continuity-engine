ALTER TABLE `rulings` ADD `kind` text DEFAULT 'canon' NOT NULL;--> statement-breakpoint
ALTER TABLE `rulings` ADD `rule` text;--> statement-breakpoint
ALTER TABLE `rulings` ADD `status` text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE `rulings` ADD `replaced_by_id` text;--> statement-breakpoint
ALTER TABLE `rulings` ADD `entity_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `rulings` ADD `watch` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `rulings` ADD `patterns` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
UPDATE `rulings` SET `kind` = 'voice' WHERE `id` IN (SELECT `object_id` FROM `versions` WHERE `object_type` = 'ruling' AND `reason` = 'record_ruling (voice)');--> statement-breakpoint
UPDATE `rulings` SET `kind` = 'character_inner_life' WHERE `id` IN (SELECT `object_id` FROM `versions` WHERE `object_type` = 'ruling' AND `reason` = 'record_ruling (character_inner_life)');
