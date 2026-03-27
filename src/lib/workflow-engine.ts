import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  workflowRequestsTable,
  auditEventsTable,
  workflowConfigsTable,
} from "@workspace/db/schema";
import { evaluateRules } from "./rules-engine.js";
import { runExternalCheck } from "./external-deps.js";
import { WorkflowConfigData, WorkflowStage, RequestStatus, Rule } from "./types.js";
import { logger } from "./logger.js";

async function addAuditEvent(
  requestId: string,
  eventType: string,
  data: Record<string, unknown>
) {
  await db.insert(auditEventsTable).values({
    requestId,
    eventType,
    stage: (data.stage as string) ?? null,
    ruleId: (data.ruleId as string) ?? null,
    ruleName: (data.ruleName as string) ?? null,
    ruleResult: (data.ruleResult as string) ?? null,
    action: (data.action as string) ?? null,
    previousStatus: (data.previousStatus as string) ?? null,
    newStatus: (data.newStatus as string) ?? null,
    details: (data.details as Record<string, unknown>) ?? null,
    metadata: (data.metadata as Record<string, unknown>) ?? null,
  });
}

async function updateRequestStatus(
  requestId: string,
  status: RequestStatus,
  extra: Record<string, unknown> = {}
) {
  const [current] = await db
    .select()
    .from(workflowRequestsTable)
    .where(eq(workflowRequestsTable.id, requestId));

  const previousStatus = current?.status;

  const updateData: Record<string, unknown> = {
    status,
    updatedAt: new Date(),
    ...extra,
  };

  if (["approved", "rejected", "failed"].includes(status)) {
    updateData.completedAt = new Date();
  }

  await db
    .update(workflowRequestsTable)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .set(updateData as any)
    .where(eq(workflowRequestsTable.id, requestId));

  if (previousStatus !== status) {
    await addAuditEvent(requestId, "status_changed", {
      previousStatus,
      newStatus: status,
      details: extra,
    });
  }
}

export async function processWorkflowRequest(requestId: string): Promise<void> {
  const [request] = await db
    .select()
    .from(workflowRequestsTable)
    .where(eq(workflowRequestsTable.id, requestId));

  if (!request) {
    throw new Error(`Request ${requestId} not found`);
  }

  const [workflowRow] = await db
    .select()
    .from(workflowConfigsTable)
    .where(eq(workflowConfigsTable.id, request.workflowId));

  if (!workflowRow) {
    throw new Error(`Workflow ${request.workflowId} not found`);
  }

  const workflow: WorkflowConfigData = {
    id: workflowRow.id,
    name: workflowRow.name,
    description: workflowRow.description ?? undefined,
    version: workflowRow.version,
    inputSchema: (workflowRow.inputSchema as Record<string, unknown>) ?? undefined,
    rules: (workflowRow.rules as Rule[]) ?? [],
    stages: (workflowRow.stages as WorkflowStage[]) ?? [],
    initialStage: workflowRow.initialStage,
  };

  await updateRequestStatus(requestId, "processing");

  const stageMap = new Map(workflow.stages.map((s) => [s.id, s]));
  const ruleMap = new Map(workflow.rules.map((r) => [r.id, r]));

  let currentStageId = workflow.initialStage;
  const payload = request.payload as Record<string, unknown>;

  while (true) {
    const stage = stageMap.get(currentStageId);
    if (!stage) {
      logger.error({ requestId, currentStageId }, "Stage not found");
      await updateRequestStatus(requestId, "failed", {
        currentStage: currentStageId,
      });
      await addAuditEvent(requestId, "error", {
        stage: currentStageId,
        details: { error: `Stage '${currentStageId}' not found in workflow config` },
      });
      return;
    }

    await db
      .update(workflowRequestsTable)
      .set({ currentStage: currentStageId, updatedAt: new Date() })
      .where(eq(workflowRequestsTable.id, requestId));

    await addAuditEvent(requestId, "stage_started", {
      stage: currentStageId,
      details: { stageName: stage.name },
    });

    const stageRules = stage.rules
      .map((ruleId) => ruleMap.get(ruleId))
      .filter((r): r is Rule => r !== undefined);

    const { results, finalAction } = evaluateRules(stageRules, payload);

    for (const result of results) {
      await addAuditEvent(requestId, "rule_evaluated", {
        stage: currentStageId,
        ruleId: result.ruleId,
        ruleName: result.ruleName,
        ruleResult: result.passed ? "pass" : "fail",
        action: result.action,
        details: {
          conditionResults: result.conditionResults,
          reason: result.reason,
        },
      });
    }

    if (finalAction === "reject") {
      const failedRule = results.find((r) => !r.passed);
      await updateRequestStatus(requestId, "rejected", {
        decision: {
          outcome: "rejected",
          reason: failedRule?.reason || "Failed rule evaluation",
          stage: currentStageId,
          ruleResults: results,
        },
      });
      await addAuditEvent(requestId, "decision_made", {
        stage: currentStageId,
        action: "reject",
        details: { reason: failedRule?.reason, ruleResults: results },
      });
      return;
    }

    if (finalAction === "manual_review") {
      await updateRequestStatus(requestId, "manual_review", {
        currentStage: currentStageId,
      });
      await addAuditEvent(requestId, "manual_review_requested", {
        stage: currentStageId,
        details: { reason: "Rules triggered manual review", ruleResults: results },
      });
      return;
    }

    if (stage.requireExternalCheck && stage.externalCheckType) {
      try {
        const checkResult = await runExternalCheck(stage.externalCheckType, payload);

        await addAuditEvent(requestId, "external_check", {
          stage: currentStageId,
          action: stage.externalCheckType,
          details: checkResult,
        });

        if (!checkResult.passed) {
          const retryCount = request.retryCount ?? 0;
          const maxRetries = stage.maxRetries ?? request.maxRetries ?? 3;

          if (retryCount < maxRetries) {
            await db
              .update(workflowRequestsTable)
              .set({
                retryCount: retryCount + 1,
                updatedAt: new Date(),
              })
              .where(eq(workflowRequestsTable.id, requestId));

            await addAuditEvent(requestId, "retry_initiated", {
              stage: currentStageId,
              details: {
                attempt: retryCount + 1,
                maxRetries,
                reason: checkResult.reason,
              },
            });

            await updateRequestStatus(requestId, "retrying");
          } else {
            const nextStage = stage.onFailure;
            if (nextStage === "rejected" || nextStage === "approved") {
              const outcome = nextStage as "rejected" | "approved";
              await updateRequestStatus(requestId, outcome, {
                decision: {
                  outcome,
                  reason: `External check failed: ${checkResult.reason}`,
                  externalCheckResult: checkResult,
                },
              });
              await addAuditEvent(requestId, "decision_made", {
                stage: currentStageId,
                action: outcome,
                details: { checkResult, maxRetriesReached: true },
              });
            } else {
              currentStageId = nextStage;
              continue;
            }
          }
          return;
        }
      } catch (err) {
        const error = err as Error;
        logger.error({ requestId, stage: currentStageId, err }, "External check failed with error");

        await addAuditEvent(requestId, "error", {
          stage: currentStageId,
          details: {
            error: error.message,
            checkType: stage.externalCheckType,
          },
        });

        const retryCount = request.retryCount ?? 0;
        const maxRetries = stage.maxRetries ?? request.maxRetries ?? 3;

        if (retryCount < maxRetries) {
          await db
            .update(workflowRequestsTable)
            .set({ retryCount: retryCount + 1, updatedAt: new Date() })
            .where(eq(workflowRequestsTable.id, requestId));

          await updateRequestStatus(requestId, "failed", { currentStage: currentStageId });
          await addAuditEvent(requestId, "retry_initiated", {
            stage: currentStageId,
            details: {
              error: error.message,
              attempt: retryCount + 1,
              maxRetries,
            },
          });
        } else {
          await updateRequestStatus(requestId, "failed", {
            decision: {
              outcome: "failed",
              reason: `External dependency failure after ${maxRetries} retries: ${error.message}`,
            },
          });
        }
        return;
      }
    }

    const nextStageId = stage.onSuccess;

    if (nextStageId === "approved") {
      await updateRequestStatus(requestId, "approved", {
        decision: {
          outcome: "approved",
          stage: currentStageId,
          ruleResults: results,
        },
      });
      await addAuditEvent(requestId, "decision_made", {
        stage: currentStageId,
        action: "approve",
        details: { ruleResults: results },
      });
      return;
    }

    if (nextStageId === "rejected") {
      await updateRequestStatus(requestId, "rejected", {
        decision: {
          outcome: "rejected",
          stage: currentStageId,
          ruleResults: results,
        },
      });
      await addAuditEvent(requestId, "decision_made", {
        stage: currentStageId,
        action: "reject",
        details: { ruleResults: results },
      });
      return;
    }

    currentStageId = nextStageId;
  }
}
