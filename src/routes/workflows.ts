import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { workflowConfigsTable } from "@workspace/db/schema";
import { z } from "zod";

const router: IRouter = Router();

const ruleConditionSchema = z.object({
  field: z.string(),
  operator: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "exists", "not_exists"]),
  value: z.unknown().optional(),
});

const ruleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  type: z.enum(["mandatory", "threshold", "conditional"]),
  conditions: z.array(ruleConditionSchema),
  action: z.enum(["approve", "reject", "manual_review", "continue"]),
  errorMessage: z.string().optional(),
});

const workflowStageSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  rules: z.array(z.string()),
  requireExternalCheck: z.boolean().optional(),
  externalCheckType: z
    .enum(["credit_bureau", "fraud_check", "kyc_verification", "identity_check"])
    .optional(),
  onSuccess: z.string(),
  onFailure: z.string(),
  maxRetries: z.number().optional(),
});

const createWorkflowSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  rules: z.array(ruleSchema),
  stages: z.array(workflowStageSchema),
  initialStage: z.string(),
});

router.get("/", async (req, res) => {
  const rows = await db.select().from(workflowConfigsTable).orderBy(workflowConfigsTable.createdAt);
  res.json({ workflows: rows });
});

router.get("/:workflowId", async (req, res) => {
  const [row] = await db
    .select()
    .from(workflowConfigsTable)
    .where(eq(workflowConfigsTable.id, req.params.workflowId));

  if (!row) {
    res.status(404).json({ error: "Workflow not found" });
    return;
  }
  res.json(row);
});

router.post("/", async (req, res) => {
  const parsed = createWorkflowSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.message });
    return;
  }

  const data = parsed.data;

  const [existing] = await db
    .select()
    .from(workflowConfigsTable)
    .where(eq(workflowConfigsTable.id, data.id));

  if (existing) {
    res.status(409).json({ error: `Workflow '${data.id}' already exists` });
    return;
  }

  const [created] = await db
    .insert(workflowConfigsTable)
    .values({
      id: data.id,
      name: data.name,
      description: data.description,
      inputSchema: data.inputSchema ?? null,
      rules: data.rules,
      stages: data.stages,
      initialStage: data.initialStage,
    })
    .returning();

  res.status(201).json(created);
});

router.put("/:workflowId", async (req, res) => {
  const parsed = createWorkflowSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.message });
    return;
  }

  const [existing] = await db
    .select()
    .from(workflowConfigsTable)
    .where(eq(workflowConfigsTable.id, req.params.workflowId));

  if (!existing) {
    res.status(404).json({ error: "Workflow not found" });
    return;
  }

  const data = parsed.data;
  const [updated] = await db
    .update(workflowConfigsTable)
    .set({
      name: data.name,
      description: data.description,
      inputSchema: data.inputSchema ?? null,
      rules: data.rules,
      stages: data.stages,
      initialStage: data.initialStage,
      version: existing.version + 1,
      updatedAt: new Date(),
    })
    .where(eq(workflowConfigsTable.id, req.params.workflowId))
    .returning();

  res.json(updated);
});

export default router;
