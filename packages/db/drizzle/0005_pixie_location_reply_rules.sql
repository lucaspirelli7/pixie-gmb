CREATE TABLE "pixie_location_reply_rules" (
	"location_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"auto_approve_min_stars" smallint,
	"auto_publish" boolean DEFAULT false NOT NULL,
	"enabled_by" text,
	"enabled_by_person" text,
	"enabled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pixie_location_reply_rules_min_stars_check" CHECK ("pixie_location_reply_rules"."auto_approve_min_stars" IS NULL OR "pixie_location_reply_rules"."auto_approve_min_stars" IN (4, 5)),
	CONSTRAINT "pixie_location_reply_rules_publish_needs_approve_check" CHECK (NOT "pixie_location_reply_rules"."auto_publish" OR "pixie_location_reply_rules"."auto_approve_min_stars" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "pixie_location_reply_rules" ADD CONSTRAINT "pixie_location_reply_rules_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pixie_location_reply_rules" ADD CONSTRAINT "pixie_location_reply_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pixie_location_reply_rules" ADD CONSTRAINT "pixie_location_reply_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pixie_location_reply_rules" ADD CONSTRAINT "pixie_location_reply_rules_enabled_by_users_id_fk" FOREIGN KEY ("enabled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pixie_location_reply_rules_workspace_idx" ON "pixie_location_reply_rules" USING btree ("workspace_id");