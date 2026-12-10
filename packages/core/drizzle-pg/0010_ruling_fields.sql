ALTER TABLE "rulings" ADD COLUMN "kind" text DEFAULT 'canon' NOT NULL;--> statement-breakpoint
ALTER TABLE "rulings" ADD COLUMN "rule" text;--> statement-breakpoint
ALTER TABLE "rulings" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "rulings" ADD COLUMN "replaced_by_id" text;--> statement-breakpoint
ALTER TABLE "rulings" ADD COLUMN "entity_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "rulings" ADD COLUMN "watch" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "rulings" ADD COLUMN "patterns" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "rulings" SET "kind" = 'voice' WHERE "id" IN (SELECT "object_id" FROM "versions" WHERE "object_type" = 'ruling' AND "reason" = 'record_ruling (voice)');--> statement-breakpoint
UPDATE "rulings" SET "kind" = 'character_inner_life' WHERE "id" IN (SELECT "object_id" FROM "versions" WHERE "object_type" = 'ruling' AND "reason" = 'record_ruling (character_inner_life)');
