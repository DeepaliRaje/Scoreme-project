import { Router, type IRouter } from "express";
import { eq, and, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  workflowRequestsTable,
  workflowConfigsTable,
  auditEventsTable,
} from "@workspace/db/schema";
import { z } from "zod";
import { randomUUID } from "crypto";
import { processWorkflowRequest } from "../lib/workflow-engine.js";

const router: IRouter = Router();

const submitRequestSchema = z.object({
  workflowId: z.string(),
  idempotencyKey: z.string().optional(),
  payload: z.record(z.string(), z.unknown()),
});

const manualDecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string(),
  reviewedBy: z.string().optional(),
});

router.get("/", async (req, res) => {
  const workflowId = req.query["workflowId"] as string | undefined;
  const status = req.query["status"] as string | undefined;
  const limit = Math.min(Number(req.query["limit"] ?? 20), 100);
  const offset = Number(req.query["offset"] ?? 0);

  const conditions = [];
  if (workflowId) conditions.push(eq(workflowRequestsTable.workflowId, workflowId));
  if (status) conditions.push(eq(workflowRequestsTable.status, status));

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [requests, countResult] = await Promise.all([
    db
      .select()
      .from(workflowRequestsTable)
      .where(where)
      .orderBy(workflowRequestsTable.createdAt)
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(workflowRequestsTable)
      .where(where),
  ]);

  res.json({ requests, total: countResult[0]?.count ?? 0 });
});

router.post("/", async (req, res) => {
  const parsed = submitRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.message });
    return;
  }

  const { workflowId, idempotencyKey, payload } = parsed.data;

  const [workflow] = await db
    .select()
    .from(workflowConfigsTable)
    .where(eq(workflowConfigsTable.id, workflowId));

  if (!workflow) {
    res.status(400).json({ error: `Workflow '${workflowId}' not found` });
    return;
  }

  if (idempotencyKey) {
    const [existing] = await db
      .select()
      .from(workflowRequestsTable)
      .where(
        and(
          eq(workflowRequestsTable.workflowId, workflowId),
          eq(workflowRequestsTable.idempotencyKey, idempotencyKey)
        )
      );

    if (existing) {
      res.status(200).json(existing);
      return;
    }
  }

  const requestId = randomUUID();

  const [created] = await db
    .insert(workflowRequestsTable)
    .values({
      id: requestId,
      workflowId,
      idempotencyKey: idempotencyKey ?? null,
      status: "pending",
      payload,
      retryCount: 0,
      maxRetries: 3,
    })
    .returning();

  await db.insert(auditEventsTable).values({
    requestId,
    eventType: "submitted",
    details: { workflowId, idempotencyKey },
  });

  processWorkflowRequest(requestId).catch((err) => {
    req.log.error({ requestId, err }, "Workflow processing failed");
  });

  res.status(201).json(created);
});

router.get("/:requestId", async (req, res) => {
  const [request] = await db
    .select()
    .from(workflowRequestsTable)
    .where(eq(workflowRequestsTable.id, req.params.requestId));

  if (!request) {
    res.status(404).json({ error: "Request not found" });
    return;
  }

  res.json(request);
});

router.post("/:requestId/retry", async (req, res) => {
  const [request] = await db
    .select()
    .from(workflowRequestsTable)
    .where(eq(workflowRequestsTable.id, req.params.requestId));

  if (!request) {
    res.status(404).json({ error: "Request not found" });
    return;
  }

  const retryableStatuses = ["failed", "rejected"];
  if (!retryableStatuses.includes(request.status)) {
    res.status(400).json({
      error: `Cannot retry request with status '${request.status}'. Only failed or rejected requests can be retried.`,
    });
    return;
  }

  if (request.retryCount >= request.maxRetries) {
    res.status(400).json({
      error: `Maximum retries (${request.maxRetries}) reached`,
    });
    return;
  }

  const [updated] = await db
    .update(workflowRequestsTable)
    .set({
      status: "pending",
      retryCount: request.retryCount + 1,
      updatedAt: new Date(),
      completedAt: null,
      decision: null,
    })
    .where(eq(workflowRequestsTable.id, req.params.requestId))
    .returning();

  await db.insert(auditEventsTable).values({
    requestId: req.params.requestId,
    eventType: "retry_initiated",
    previousStatus: request.status,
    newStatus: "pending",
    details: { attempt: request.retryCount + 1, maxRetries: request.maxRetries },
  });

  processWorkflowRequest(req.params.requestId).catch((err) => {
    req.log.error({ requestId: req.params.requestId, err }, "Retry processing failed");
  });

  res.json(updated);
});

router.post("/:requestId/decision", async (req, res) => {
  const [request] = await db
    .select()
    .from(workflowRequestsTable)
    .where(eq(workflowRequestsTable.id, req.params.requestId));

  if (!request) {
    res.status(404).json({ error: "Request not found" });
    return;
  }

  if (request.status !== "manual_review") {
    res.status(400).json({
      error: `Request is not in manual review state (current: ${request.status})`,
    });
    return;
  }

  const parsed = manualDecisionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.message });
    return;
  }

  const { decision, reason, reviewedBy } = parsed.data;
  const newStatus = decision === "approve" ? "approved" : "rejected";

  const [updated] = await db
    .update(workflowRequestsTable)
    .set({
      status: newStatus,
      decision: { outcome: decision, reason, reviewedBy, manualDecision: true },
      updatedAt: new Date(),
      completedAt: new Date(),
    })
    .where(eq(workflowRequestsTable.id, req.params.requestId))
    .returning();

  await db.insert(auditEventsTable).values({
    requestId: req.params.requestId,
    eventType: "manual_decision_recorded",
    previousStatus: "manual_review",
    newStatus,
    action: decision,
    details: { reason, reviewedBy },
  });

  res.json(updated);
});

router.get("/:requestId/audit", async (req, res) => {
  const [request] = await db
    .select()
    .from(workflowRequestsTable)
    .where(eq(workflowRequestsTable.id, req.params.requestId));

  if (!request) {
    res.status(404).json({ error: "Request not found" });
    return;
  }

  const events = await db
    .select()
    .from(auditEventsTable)
    .where(eq(auditEventsTable.requestId, req.params.requestId))
    .orderBy(auditEventsTable.createdAt);

  res.json({ requestId: req.params.requestId, events });
});

export default router;
