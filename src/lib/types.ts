export type RuleOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "exists"
  | "not_exists";

export type RuleType = "mandatory" | "threshold" | "conditional";
export type RuleAction = "approve" | "reject" | "manual_review" | "continue";

export interface RuleCondition {
  field: string;
  operator: RuleOperator;
  value?: unknown;
}

export interface Rule {
  id: string;
  name: string;
  description?: string;
  type: RuleType;
  conditions: RuleCondition[];
  action: RuleAction;
  errorMessage?: string;
}

export interface WorkflowStage {
  id: string;
  name: string;
  description?: string;
  rules: string[];
  requireExternalCheck?: boolean;
  externalCheckType?: "credit_bureau" | "fraud_check" | "kyc_verification" | "identity_check";
  onSuccess: string;
  onFailure: string;
  maxRetries?: number;
}

export interface WorkflowConfigData {
  id: string;
  name: string;
  description?: string;
  version: number;
  inputSchema?: Record<string, unknown>;
  rules: Rule[];
  stages: WorkflowStage[];
  initialStage: string;
}

export type RequestStatus =
  | "pending"
  | "processing"
  | "approved"
  | "rejected"
  | "manual_review"
  | "failed"
  | "retrying";

export type EventType =
  | "submitted"
  | "stage_started"
  | "rule_evaluated"
  | "external_check"
  | "decision_made"
  | "status_changed"
  | "retry_initiated"
  | "manual_review_requested"
  | "manual_decision_recorded"
  | "error";

export interface ExternalCheckResult {
  passed: boolean;
  score?: number;
  flags?: string[];
  provider?: string;
  reason?: string;
}
