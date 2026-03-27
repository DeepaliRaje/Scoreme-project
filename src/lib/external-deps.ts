import { ExternalCheckResult } from "./types.js";

const SIMULATED_FAILURE_RATE = 0.15;

function randomDelay(minMs = 100, maxMs = 400): Promise<void> {
  const ms = Math.floor(Math.random() * (maxMs - minMs)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldSimulateFailure(): boolean {
  return Math.random() < SIMULATED_FAILURE_RATE;
}

export async function runCreditBureauCheck(
  payload: Record<string, unknown>
): Promise<ExternalCheckResult> {
  await randomDelay(200, 600);

  if (shouldSimulateFailure()) {
    throw new Error("Credit bureau service temporarily unavailable");
  }

  const income = typeof payload["annualIncome"] === "number" ? payload["annualIncome"] : 0;
  const requestedAmount = typeof payload["requestedAmount"] === "number" ? payload["requestedAmount"] : 0;
  const existingDebt = typeof payload["existingDebt"] === "number" ? payload["existingDebt"] : 0;

  const debtToIncomeRatio = income > 0 ? (existingDebt + requestedAmount) / income : 1;
  const score = Math.max(300, Math.min(850, 750 - Math.floor(debtToIncomeRatio * 300)));

  const passed = score >= 620;
  const flags: string[] = [];
  if (debtToIncomeRatio > 0.4) flags.push("HIGH_DEBT_TO_INCOME");
  if (score < 620) flags.push("LOW_CREDIT_SCORE");

  return {
    passed,
    score,
    flags,
    provider: "CreditBureau-Sim-v1",
    reason: passed
      ? `Credit score ${score} meets minimum threshold (620)`
      : `Credit score ${score} below minimum threshold (620)`,
  };
}

export async function runFraudCheck(
  payload: Record<string, unknown>
): Promise<ExternalCheckResult> {
  await randomDelay(150, 400);

  if (shouldSimulateFailure()) {
    throw new Error("Fraud detection service timeout");
  }

  const flags: string[] = [];

  const email = typeof payload["email"] === "string" ? payload["email"] : "";
  if (email.includes("+")) flags.push("UNUSUAL_EMAIL_FORMAT");

  const ip = typeof payload["ipAddress"] === "string" ? payload["ipAddress"] : "";
  if (ip.startsWith("10.") || ip.startsWith("192.168.")) {
    flags.push("PRIVATE_IP_ADDRESS");
  }

  const previousClaims = typeof payload["previousClaims"] === "number" ? payload["previousClaims"] : 0;
  if (previousClaims > 2) flags.push("HIGH_CLAIM_FREQUENCY");

  const riskScore = flags.length * 25;
  const passed = riskScore < 50;

  return {
    passed,
    score: 100 - riskScore,
    flags,
    provider: "FraudDetect-Sim-v2",
    reason: passed
      ? "No significant fraud indicators detected"
      : `Fraud risk score ${riskScore}/100 exceeds threshold`,
  };
}

export async function runKycVerification(
  payload: Record<string, unknown>
): Promise<ExternalCheckResult> {
  await randomDelay(300, 800);

  if (shouldSimulateFailure()) {
    throw new Error("KYC verification service connection refused");
  }

  const flags: string[] = [];
  const hasDocumentId = Boolean(payload["documentId"]);
  const hasDob = Boolean(payload["dateOfBirth"]);
  const hasAddress = Boolean(payload["address"]);

  if (!hasDocumentId) flags.push("MISSING_DOCUMENT_ID");
  if (!hasDob) flags.push("MISSING_DATE_OF_BIRTH");
  if (!hasAddress) flags.push("MISSING_ADDRESS");

  const passed = flags.length === 0;

  return {
    passed,
    flags,
    provider: "KYC-Sim-v1",
    reason: passed
      ? "Identity verification successful"
      : `KYC failed: ${flags.join(", ")}`,
  };
}

export async function runIdentityCheck(
  payload: Record<string, unknown>
): Promise<ExternalCheckResult> {
  await randomDelay(100, 300);

  if (shouldSimulateFailure()) {
    throw new Error("Identity check service unavailable");
  }

  const ssn = typeof payload["ssn"] === "string" ? payload["ssn"] : "";
  const name = typeof payload["fullName"] === "string" ? payload["fullName"] : "";
  const flags: string[] = [];

  if (!ssn) flags.push("MISSING_SSN");
  if (!name) flags.push("MISSING_FULL_NAME");

  const passed = flags.length === 0;

  return {
    passed,
    flags,
    provider: "IdentityCheck-Sim-v1",
    reason: passed ? "Identity verified" : `Identity check failed: ${flags.join(", ")}`,
  };
}

export async function runExternalCheck(
  checkType: string,
  payload: Record<string, unknown>
): Promise<ExternalCheckResult> {
  switch (checkType) {
    case "credit_bureau":
      return runCreditBureauCheck(payload);
    case "fraud_check":
      return runFraudCheck(payload);
    case "kyc_verification":
      return runKycVerification(payload);
    case "identity_check":
      return runIdentityCheck(payload);
    default:
      throw new Error(`Unknown external check type: ${checkType}`);
  }
}
