import { Rule, RuleCondition, RuleOperator } from "./types.js";

export interface RuleEvaluationResult {
  ruleId: string;
  ruleName: string;
  passed: boolean;
  action: string;
  conditionResults: ConditionResult[];
  reason?: string;
}

interface ConditionResult {
  field: string;
  operator: RuleOperator;
  expectedValue?: unknown;
  actualValue: unknown;
  passed: boolean;
}

function getFieldValue(payload: Record<string, unknown>, field: string): unknown {
  const parts = field.split(".");
  let current: unknown = payload;
  for (const part of parts) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function evaluateCondition(
  condition: RuleCondition,
  payload: Record<string, unknown>
): ConditionResult {
  const actualValue = getFieldValue(payload, condition.field);
  let passed = false;

  switch (condition.operator) {
    case "eq":
      passed = actualValue === condition.value;
      break;
    case "neq":
      passed = actualValue !== condition.value;
      break;
    case "gt":
      passed = typeof actualValue === "number" && typeof condition.value === "number"
        ? actualValue > condition.value
        : false;
      break;
    case "gte":
      passed = typeof actualValue === "number" && typeof condition.value === "number"
        ? actualValue >= condition.value
        : false;
      break;
    case "lt":
      passed = typeof actualValue === "number" && typeof condition.value === "number"
        ? actualValue < condition.value
        : false;
      break;
    case "lte":
      passed = typeof actualValue === "number" && typeof condition.value === "number"
        ? actualValue <= condition.value
        : false;
      break;
    case "contains":
      if (typeof actualValue === "string" && typeof condition.value === "string") {
        passed = actualValue.toLowerCase().includes(condition.value.toLowerCase());
      } else if (Array.isArray(actualValue)) {
        passed = actualValue.includes(condition.value);
      }
      break;
    case "exists":
      passed = actualValue !== undefined && actualValue !== null;
      break;
    case "not_exists":
      passed = actualValue === undefined || actualValue === null;
      break;
  }

  return {
    field: condition.field,
    operator: condition.operator,
    expectedValue: condition.value,
    actualValue,
    passed,
  };
}

export function evaluateRule(
  rule: Rule,
  payload: Record<string, unknown>
): RuleEvaluationResult {
  const conditionResults = rule.conditions.map((c) =>
    evaluateCondition(c, payload)
  );

  const allPassed = conditionResults.every((r) => r.passed);

  const failedConditions = conditionResults.filter((r) => !r.passed);
  const reason = allPassed
    ? undefined
    : rule.errorMessage ||
      `Failed conditions: ${failedConditions
        .map((c) => `${c.field} ${c.operator} ${JSON.stringify(c.expectedValue)} (got ${JSON.stringify(c.actualValue)})`)
        .join(", ")}`;

  return {
    ruleId: rule.id,
    ruleName: rule.name,
    passed: allPassed,
    action: allPassed ? rule.action : "continue",
    conditionResults,
    reason,
  };
}

export function evaluateRules(
  rules: Rule[],
  payload: Record<string, unknown>
): { results: RuleEvaluationResult[]; finalAction: string; passed: boolean } {
  const results: RuleEvaluationResult[] = [];
  let finalAction = "continue";
  let overallPassed = true;

  for (const rule of rules) {
    const result = evaluateRule(rule, payload);
    results.push(result);

    if (!result.passed) {
      overallPassed = false;
      finalAction = rule.action;
      if (rule.action === "reject" || rule.action === "manual_review") {
        break;
      }
    } else {
      if (rule.action === "approve") {
        finalAction = "approve";
        break;
      }
      if (rule.action === "manual_review") {
        finalAction = "manual_review";
        break;
      }
    }
  }

  if (overallPassed && finalAction === "continue") {
    finalAction = "approve";
  }

  return { results, finalAction, passed: overallPassed };
}
