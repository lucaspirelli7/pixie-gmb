import { randomInt, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import {
  createDb,
  locations,
  memberships,
  organizations,
  reviews,
  users,
  workspaces,
} from "@opengmb/db";
import { loadActor, type Actor } from "./actor";
import { CoreError } from "./errors";
import { executeAction, executeToolCall } from "./executor";
import { seedMockGoogleConnection } from "./google/dev-seed";
import { REPLY_PUBLISH_QUEUE } from "./reviews/reply-jobs";

const url = process.env.DATABASE_URL_TEST;
if (!url) throw new Error("DATABASE_URL_TEST is not set");
const { db, sql } = createDb(url);
const boss = new PgBoss(url);
beforeAll(async () => {
  await boss.start();
  await boss.createQueue(REPLY_PUBLISH_QUEUE);
});
afterAll(async () => {
  await boss.stop();
  await sql.end();
});
const saved = process.env.PIXIE_TRUSTED_TOKEN_IDS;
afterEach(() => {
  if (saved === undefined) delete process.env.PIXIE_TRUSTED_TOKEN_IDS;
  else process.env.PIXIE_TRUSTED_TOKEN_IDS = saved;
});

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const uniqDigits = () => `${Date.now()}${randomInt(100_000_000, 1_000_000_000)}`;

type Rule = {
  locationId: string;
  custom: boolean;
  autoApproveMinStars: 4 | 5 | null;
  autoPublish: boolean;
  enabledByPerson: string | null;
  enabledAt: string | null;
  locked: boolean;
};

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof CoreError ? e.code : `other:${String(e)}`;
  }
}

async function setup(opts: { hipaa?: boolean } = {}) {
  const [org] = await db
    .insert(organizations)
    .values({ name: `org-${uniq()}` })
    .returning();
  const orgId = org!.id;
  const userId = `u-${uniq()}`;
  const email = `${userId}@example.test`;
  await db.insert(users).values({ id: userId, name: "Owner", email });
  await db.insert(memberships).values({ orgId, userId, role: "owner" });
  const [ws] = await db
    .insert(workspaces)
    .values({ orgId, name: "Pixie", hipaaCoveredEntity: opts.hipaa ?? false })
    .returning();
  const { connectionId } = await seedMockGoogleConnection(db, email);
  const mkLoc = async (name: string) => {
    const n = uniqDigits();
    const [l] = await db
      .insert(locations)
      .values({
        orgId,
        workspaceId: ws!.id,
        name,
        googleAccountName: `accounts/7${n.slice(-8)}`,
        googleLocationId: `locations/7${n.slice(-10)}`,
        connectionId,
      })
      .returning();
    return l!;
  };
  const mkReview = async (loc: { id: string; googleLocationId: string | null }, rating: number) => {
    const now = new Date();
    const [r] = await db
      .insert(reviews)
      .values({
        orgId,
        workspaceId: ws!.id,
        locationId: loc.id,
        googleReviewName: `${loc.googleLocationId}/reviews/${uniqDigits()}`,
        reviewerDisplayName: "Pat",
        starRating: rating,
        comment: "Great place",
        createTime: now,
        updateTime: now,
      })
      .returning();
    return r!;
  };
  const owner = await loadActor(db, { userId, surface: "ui", actorType: "user" });
  const apiTokenId = randomUUID();
  const tokenBase = await loadActor(db, {
    userId,
    surface: "mcp",
    actorType: "api_token",
    apiTokenId,
    scopes: ["read", "write"],
  });
  const pixie = {
    ...tokenBase,
    tokenMode: "full_autonomy",
    actingPerson: "lucas@estudiopixie.example",
  } as Actor;
  return { orgId, workspaceId: ws!.id, owner, pixie, apiTokenId, mkLoc, mkReview };
}

const run = <T>(actor: Actor, name: string, input: unknown) =>
  executeAction(db, actor, name, input) as Promise<T>;

async function submit(actor: Actor, reviewId: string) {
  const { reply } = await run<{ reply: { id: string } }>(actor, "reviewReplies.createDraft", {
    reviewId,
    body: `Thank you, ${uniq()}.`,
  });
  return run<{ outcome: string; publishQueued: boolean }>(actor, "reviewReplies.submit", {
    id: reply.id,
    acknowledgeWarnings: true,
  });
}

describe("per-location approval rules (Pixie fork)", () => {
  it("only the selected location auto-approves and auto-publishes; the rest of the workspace stays manual", async () => {
    const s = await setup();
    const chosen = await s.mkLoc("Óptica Nayco");
    const other = await s.mkLoc("BettaErp");
    await run(s.owner, "pixieLocationReplyRules.set", {
      locationId: chosen.id,
      autoApproveMinStars: 4,
      autoPublish: true,
    });

    const auto = await submit(s.owner, (await s.mkReview(chosen, 5)).id);
    expect(auto).toMatchObject({ outcome: "approved", publishQueued: true });
    const manual = await submit(s.owner, (await s.mkReview(other, 5)).id);
    expect(manual).toMatchObject({ outcome: "pending_approval", publishQueued: false });
    // 1-3 stars are always manual, whatever the rule.
    const low = await submit(s.owner, (await s.mkReview(chosen, 3)).id);
    expect(low).toMatchObject({ outcome: "pending_approval", publishQueued: false });
  });

  it("auto-approve without auto-publish leaves the reply approved, waiting to be published", async () => {
    const s = await setup();
    const loc = await s.mkLoc("Clinic");
    await run(s.owner, "pixieLocationReplyRules.set", {
      locationId: loc.id,
      autoApproveMinStars: 5,
    });
    expect(await submit(s.owner, (await s.mkReview(loc, 5)).id)).toMatchObject({
      outcome: "approved",
      publishQueued: false,
    });
    expect(await submit(s.owner, (await s.mkReview(loc, 4)).id)).toMatchObject({
      outcome: "pending_approval",
    });
  });

  it("list shows every location, which have their own rule, and inherit removes it", async () => {
    const s = await setup();
    const a = await s.mkLoc("A");
    const b = await s.mkLoc("B");
    await run(s.owner, "pixieLocationReplyRules.set", {
      locationId: a.id,
      autoApproveMinStars: 4,
      autoPublish: true,
    });
    const { rules } = await run<{ rules: Rule[] }>(s.owner, "pixieLocationReplyRules.list", {
      workspaceId: s.workspaceId,
    });
    const byId = new Map(rules.map((r) => [r.locationId, r]));
    expect(byId.get(a.id)).toMatchObject({
      custom: true,
      autoApproveMinStars: 4,
      autoPublish: true,
      locked: false,
    });
    expect(byId.get(a.id)!.enabledAt).not.toBeNull();
    expect(byId.get(b.id)).toMatchObject({
      custom: false,
      autoApproveMinStars: null,
      autoPublish: false,
    });

    const back = await run<Rule>(s.owner, "pixieLocationReplyRules.set", {
      locationId: a.id,
      inherit: true,
    });
    expect(back).toMatchObject({ custom: false, autoApproveMinStars: null });
  });

  it("auto-publish needs auto-approve, and a HIPAA covered entity refuses the rule", async () => {
    const s = await setup();
    const loc = await s.mkLoc("Clinic");
    expect(
      await codeOf(
        run(s.owner, "pixieLocationReplyRules.set", { locationId: loc.id, autoPublish: true }),
      ),
    ).toBe("INVALID_INPUT");
    const h = await setup({ hipaa: true });
    const hLoc = await h.mkLoc("Dental");
    expect(
      await codeOf(
        run(h.owner, "pixieLocationReplyRules.set", {
          locationId: hLoc.id,
          autoApproveMinStars: 4,
        }),
      ),
    ).toBe("INVALID_INPUT");
  });

  it("Pixie can set it as a delegated action and the rule records the person; without the trusted token nothing changes", async () => {
    const s = await setup();
    const loc = await s.mkLoc("Clinic");
    // Without the trusted token it only becomes a proposal for a person in OpenGMB (or fails): never applied.
    await executeToolCall(db, s.pixie, "pixieLocationReplyRules.set", {
      locationId: loc.id,
      autoApproveMinStars: 4,
    }).catch(() => null);
    const before = await run<{ rules: Rule[] }>(s.owner, "pixieLocationReplyRules.list", {
      locationIds: [loc.id],
    });
    expect(before.rules[0]).toMatchObject({ custom: false, autoApproveMinStars: null });
    process.env.PIXIE_TRUSTED_TOKEN_IDS = s.apiTokenId;
    const out = (await executeToolCall(db, s.pixie, "pixieLocationReplyRules.set", {
      locationId: loc.id,
      autoApproveMinStars: 4,
      autoPublish: true,
    })) as Rule;
    expect(out).toMatchObject({
      custom: true,
      autoApproveMinStars: 4,
      autoPublish: true,
      enabledByPerson: "lucas@estudiopixie.example",
    });
  });

  it("an unknown location or one from another organization is NOT_FOUND", async () => {
    const s = await setup();
    const t = await setup();
    const loc = await t.mkLoc("Ajena");
    expect(
      await codeOf(
        run(s.owner, "pixieLocationReplyRules.set", { locationId: loc.id, autoApproveMinStars: 4 }),
      ),
    ).toBe("NOT_FOUND");
    const [row] = await db.select().from(locations).where(eq(locations.id, loc.id));
    expect(row).toBeDefined();
  });
});
