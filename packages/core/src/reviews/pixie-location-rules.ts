import { eq } from "drizzle-orm";
import { pixieLocationReplyRules, workspaces, type Tx } from "@opengmb/db";
import { autoApproveAllowed } from "../review-requests/identity";
import { getWorkspaceReplySettings, type WorkspaceReplySettings } from "./workspace-settings";

/**
 * Pixie fork: the reply settings for one location. The workspace settings, with the location's approval rule
 * (pixie_location_reply_rules) in place of the workspace's autoApproveMinStars and autoPublish when the location
 * has one. A HIPAA covered entity still reads as off whatever is stored.
 */
export async function getReplySettingsForLocation(
  tx: Tx,
  workspaceId: string,
  locationId: string,
): Promise<WorkspaceReplySettings> {
  const settings = await getWorkspaceReplySettings(tx, workspaceId);
  const [rule] = await tx
    .select({
      min: pixieLocationReplyRules.autoApproveMinStars,
      publish: pixieLocationReplyRules.autoPublish,
    })
    .from(pixieLocationReplyRules)
    .where(eq(pixieLocationReplyRules.locationId, locationId));
  if (!rule) return settings;
  const next: WorkspaceReplySettings = {
    ...settings,
    autoApproveMinStars: rule.min as 4 | 5 | null,
    autoPublish: rule.publish,
  };
  if (next.autoApproveMinStars === null && !next.autoPublish) return next;
  const [w] = await tx
    .select({ hipaa: workspaces.hipaaCoveredEntity })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return autoApproveAllowed({ hipaaCoveredEntity: w?.hipaa ?? false })
    ? next
    : { ...next, autoApproveMinStars: null, autoPublish: false };
}
