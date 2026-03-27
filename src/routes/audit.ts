import { Router, type IRouter } from "express";
import { eq, and, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditEventsTable } from "@workspace/db/schema";

const router: IRouter = Router();

router.get("/", async (req, res) => {
  const requestId = req.query["requestId"] as string | undefined;
  const eventType = req.query["eventType"] as string | undefined;
  const limit = Math.min(Number(req.query["limit"] ?? 50), 200);
  const offset = Number(req.query["offset"] ?? 0);

  const conditions = [];
  if (requestId) conditions.push(eq(auditEventsTable.requestId, requestId));
  if (eventType) conditions.push(eq(auditEventsTable.eventType, eventType));

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [events, countResult] = await Promise.all([
    db
      .select()
      .from(auditEventsTable)
      .where(where)
      .orderBy(auditEventsTable.createdAt)
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(auditEventsTable)
      .where(where),
  ]);

  res.json({ events, total: countResult[0]?.count ?? 0 });
});

export default router;
