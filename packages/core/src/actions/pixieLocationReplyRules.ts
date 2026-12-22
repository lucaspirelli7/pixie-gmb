import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { locations, pixieLocationReplyRules, workspaces, type Tx } from "@opengmb/db";
import { AccessError, authorize, workspaceScope, type Actor } from "../actor";
import { CoreError } from "../errors";
import { defineAction } from "../registry";
import { autoApproveAllowed } from "../review-requests/identity";
import { getWorkspaceReplySettings } from "../reviews/workspace-settings";

/**
 * Pixie fork: per-location approval rules (pixie_location_reply_rules, read in reviews/pixie-location-rules.ts).
 * A location with a rule uses it instead of the workspace's autoApproveMinStars and autoPublish.
 */
const minStars = z.union([z.literal(4), z.literal(5), z.null()]);

const ruleOut = z.object({
  locationId: z.string(),
  workspaceId: z.string(),
  /** True when the location has its own rule; false = it follows the workspace rule. */
  custom: z.boolean(),
  autoApproveMinStars: minStars,
  autoPublish: z.boolean(),
  enabledByPerson: z.string().nullable(),
  enabledAt: z.string().nullable(),
  /** HIPAA covered entity: auto-approve and auto-publish read as off and cannot be turned on. */
  locked: z.boolean(),
});

type RuleFilter = { workspaceId?: string; locationIds?: string[] };
const NO_ID = "00000000-0000-0000-0000-000000000000";

async function listRules(
  tx: Tx,
  actor: Actor,
  input: RuleFilter,
): Promise<z.input<typeof ruleOut>[]> {
  const scope = workspaceScope(actor);
  const rows = await tx
    .select({
      locationId: locations.id,
      workspaceId: locations.workspaceId,
      hipaa: workspaces.hipaaCoveredEntity,
      ruleMin: pixieLocationReplyRules.autoApproveMinStars,
      rulePublish: pixieLocationReplyRules.autoPublish,
      ruleLocation: pixieLocationReplyRules.locationId,
      enabledByPerson: pixieLocationReplyRules.enabledByPerson,
      enabledBy: pixieLocationReplyRules.enabledBy,
      enabledAt: pixieLocationReplyRules.enabledAt,
    })
    .from(locations)
    .innerJoin(workspaces, eq(workspaces.id, locations.workspaceId))
    .leftJoin(pixieLocationReplyRules, eq(pixieLocationReplyRules.locationId, locations.id))
    .where(
      and(
        eq(locations.orgId, actor.orgId),
        scope === "all"
          ? undefined
          : inArray(locations.workspaceId, scope.length ? scope : [NO_ID]),
        input.workspaceId ? eq(locations.workspaceId, input.workspaceId) : undefined,
        input.locationIds
          ? inArray(locations.id, input.locationIds.length ? input.locationIds : [NO_ID])
          : undefined,
      ),
    );
  const byWorkspace = new Map<string, { min: 4 | 5 | null; publish: boolean }>();
  const rules: z.input<typeof ruleOut>[] = [];
  for (const r of rows) {
    let ws = byWorkspace.get(r.workspaceId);
    if (!ws) {
      const s = await getWorkspaceReplySettings(tx, r.workspaceId);
      ws = { min: s.autoApproveMinStars, publish: s.autoPublish };
      byWorkspace.set(r.workspaceId, ws);
    }
    const locked = !autoApproveAllowed({ hipaaCoveredEntity: r.hipaa });
    const custom = r.ruleLocation !== null;
    const min = locked ? null : custom ? (r.ruleMin as 4 | 5 | null) : ws.min;
    rules.push({
      locationId: r.locationId,
      workspaceId: r.workspaceId,
      custom,
      autoApproveMinStars: min,
      autoPublish: locked ? false : custom ? r.rulePublish === true : ws.publish,
      enabledByPerson: custom
        ? (r.enabledByPerson ?? (r.enabledBy ? `user:${r.enabledBy}` : null))
        : null,
      enabledAt: custom && r.enabledAt ? r.enabledAt.toISOString() : null,
      locked,
    });
  }
  return rules;
}

export const pixieLocationReplyRulesList = defineAction({
  name: "pixieLocationReplyRules.list",
  description:
    "Pixie fork. List the per-location approval rules: for every location in scope (optionally only workspaceId or locationIds), custom says whether it has its own rule; autoApproveMinStars (4, 5 or null) and autoPublish are the rule in effect for that location (its own, else the workspace's). locked is true for a HIPAA covered entity. 1-3 star replies are always manual.",
  input: z.object({
    workspaceId: z.uuid().optional(),
    locationIds: z.array(z.uuid()).max(500).optional(),
  }),
  output: z.object({ rules: z.array(ruleOut) }),
  permission: "review:read",
  kind: "read",
  async handler({ tx, actor }, input) {
    return { rules: await listRules(tx, actor, input) };
  },
});

export const pixieLocationReplyRulesSet = defineAction({
  name: "pixieLocationReplyRules.set",
  description:
    "Pixie fork. Set one location's approval rule: autoApproveMinStars 4 or 5 auto-approves replies to that location's reviews rated at least that (null = always manual); autoPublish publishes them once approved (needs autoApproveMinStars). It replaces the workspace rule for that location only. inherit true removes the location's rule so it follows the workspace again. Turning it on is the client's express consent for publishing those replies: it records who (the person who approved it in Pixie, or the signed-in owner/admin) and when. Refused for a HIPAA covered entity. 1-3 star replies are always manual. Needs review:configure. An API token can apply it only as a Pixie delegated action.",
  input: z.object({
    locationId: z.uuid(),
    inherit: z.boolean().optional(),
    autoApproveMinStars: minStars.optional(),
    autoPublish: z.boolean().optional(),
  }),
  output: ruleOut,
  permission: "review:configure",
  kind: "write",
  async handler({ tx, actor, audit }, input) {
    const [loc] = await tx
      .select({
        id: locations.id,
        workspaceId: locations.workspaceId,
        hipaa: workspaces.hipaaCoveredEntity,
      })
      .from(locations)
      .innerJoin(workspaces, eq(workspaces.id, locations.workspaceId))
      .where(and(eq(locations.id, input.locationId), eq(locations.orgId, actor.orgId)));
    if (!loc) throw new AccessError("NOT_FOUND", "Location not found");
    authorize(actor, "review:configure", { workspaceId: loc.workspaceId });
    const locked = !autoApproveAllowed({ hipaaCoveredEntity: loc.hipaa });

    const [before] = await tx
      .select()
      .from(pixieLocationReplyRules)
      .where(eq(pixieLocationReplyRules.locationId, loc.id));

    if (input.inherit === true) {
      if (before)
        await tx
          .delete(pixieLocationReplyRules)
          .where(eq(pixieLocationReplyRules.locationId, loc.id));
      await audit({
        action: "pixie.location_reply_rule.update",
        entityType: "location",
        entityId: loc.id,
        before: before
          ? { autoApproveMinStars: before.autoApproveMinStars, autoPublish: before.autoPublish }
          : null,
        after: null,
      });
      return (await listRules(tx, actor, { locationIds: [loc.id] }))[0]!;
    }

    const min =
      input.autoApproveMinStars !== undefined
        ? input.autoApproveMinStars
        : ((before?.autoApproveMinStars as 4 | 5 | null) ?? null);
    const publish =
      input.autoPublish !== undefined ? input.autoPublish : (before?.autoPublish ?? false);
    if (publish && min === null) {
      throw new CoreError(
        "INVALID_INPUT",
        "Auto-publish needs auto-approve (4 or 5 stars) on this location.",
      );
    }
    if (locked && (min !== null || publish)) {
      throw new CoreError(
        "INVALID_INPUT",
        "Auto-approve is locked off because this client is a HIPAA covered entity. Every reply needs a person to approve it.",
      );
    }
    const wasOn = (before?.autoApproveMinStars ?? null) !== null;
    const isOn = min !== null;
    const now = new Date();
    const values = {
      autoApproveMinStars: min,
      autoPublish: publish,
      ...(isOn !== wasOn || !before
        ? {
            enabledBy: isOn ? actor.userId : null,
            enabledByPerson: isOn ? (actor.actingPerson ?? null) : null,
            enabledAt: isOn ? now : null,
          }
        : {}),
      updatedAt: now,
    };
    await tx
      .insert(pixieLocationReplyRules)
      .values({ locationId: loc.id, orgId: actor.orgId, workspaceId: loc.workspaceId, ...values })
      .onConflictDoUpdate({ target: pixieLocationReplyRules.locationId, set: values });
    await audit({
      action: "pixie.location_reply_rule.update",
      entityType: "location",
      entityId: loc.id,
      before: before
        ? { autoApproveMinStars: before.autoApproveMinStars, autoPublish: before.autoPublish }
        : null,
      after: {
        autoApproveMinStars: min,
        autoPublish: publish,
        actingPerson: actor.actingPerson ?? null,
      },
    });
    return (await listRules(tx, actor, { locationIds: [loc.id] }))[0]!;
  },
});
