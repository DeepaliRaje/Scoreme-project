import { describe, it, expect } from "vitest";
import { evaluateRule, evaluateRules } from "../lib/rules-engine.js";
import type { Rule } from "../lib/types.js";

// ---------------------------------------------------------------------------
// evaluateRule — unit tests
// ---------------------------------------------------------------------------

describe("evaluateRule — mandatory checks", () => {
  const rule: Rule = {
    id: "min-age",
    name: "Minimum Age",
    type: "mandatory",
    conditions: [{ field: "age", operator: "gte", value: 18 }],
    action: "reject",
    errorMessage: "Must be 18+",
  };

  it("passes when condition is met", () => {
    const result = evaluateRule(rule, { age: 25 });
    expect(result.passed).toBe(true);
    expect(result.ruleId).toBe("min-age");
  });

  it("fails when condition is not met", () => {
    const result = evaluateRule(rule, { age: 16 });
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("18+");
  });

  it("fails when field is missing", () => {
    const result = evaluateRule(rule, {});
    expect(result.passed).toBe(false);
  });
});

describe("evaluateRule — threshold checks", () => {
  const incomeRule: Rule = {
    id: "income",
    name: "Income Check",
    type: "threshold",
    conditions: [{ field: "annualIncome", operator: "gte", value: 25000 }],
    action: "reject",
  };

  it("passes above threshold", () => {
    expect(evaluateRule(incomeRule, { annualIncome: 50000 }).passed).toBe(true);
  });

  it("passes exactly at threshold", () => {
    expect(evaluateRule(incomeRule, { annualIncome: 25000 }).passed).toBe(true);
  });

  it("fails below threshold", () => {
    expect(evaluateRule(incomeRule, { annualIncome: 10000 }).passed).toBe(false);
  });
});

describe("evaluateRule — conditional branching (all operators)", () => {
  function rule(operator: Rule["conditions"][0]["operator"], value?: unknown): Rule {
    return {
      id: "r",
      name: "Test",
      type: "conditional",
      conditions: [{ field: "val", operator, value }],
      action: "continue",
    };
  }

  it("eq — matches", () => expect(evaluateRule(rule("eq", "active"), { val: "active" }).passed).toBe(true));
  it("eq — no match", () => expect(evaluateRule(rule("eq", "active"), { val: "pending" }).passed).toBe(false));
  it("neq — matches", () => expect(evaluateRule(rule("neq", "banned"), { val: "active" }).passed).toBe(true));
  it("neq — no match", () => expect(evaluateRule(rule("neq", "banned"), { val: "banned" }).passed).toBe(false));
  it("gt — matches", () => expect(evaluateRule(rule("gt", 100), { val: 101 }).passed).toBe(true));
  it("gt — boundary", () => expect(evaluateRule(rule("gt", 100), { val: 100 }).passed).toBe(false));
  it("lt — matches", () => expect(evaluateRule(rule("lt", 100), { val: 99 }).passed).toBe(true));
  it("lte — boundary", () => expect(evaluateRule(rule("lte", 100), { val: 100 }).passed).toBe(true));
  it("contains — string", () => expect(evaluateRule(rule("contains", "acc"), { val: "accident" }).passed).toBe(true));
  it("contains — array", () => expect(evaluateRule(rule("contains", "B"), { val: ["A", "B"] }).passed).toBe(true));
  it("exists — present", () => expect(evaluateRule(rule("exists"), { val: 0 }).passed).toBe(true));
  it("exists — missing", () => expect(evaluateRule(rule("exists"), {}).passed).toBe(false));
  it("not_exists — missing", () => expect(evaluateRule(rule("not_exists"), {}).passed).toBe(true));
  it("not_exists — present", () => expect(evaluateRule(rule("not_exists"), { val: "x" }).passed).toBe(false));
});

describe("evaluateRule — nested dot-notation field access", () => {
  const rule: Rule = {
    id: "r",
    name: "City",
    type: "conditional",
    conditions: [{ field: "address.city", operator: "eq", value: "New York" }],
    action: "continue",
  };

  it("resolves nested field", () => {
    expect(evaluateRule(rule, { address: { city: "New York" } }).passed).toBe(true);
  });

  it("returns false when nested parent is missing", () => {
    expect(evaluateRule(rule, {}).passed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// evaluateRules — multi-step evaluation
// ---------------------------------------------------------------------------

describe("evaluateRules — multi-step evaluation", () => {
  const ageRule: Rule = {
    id: "age", name: "Age", type: "mandatory",
    conditions: [{ field: "age", operator: "gte", value: 18 }],
    action: "reject",
  };
  const incomeRule: Rule = {
    id: "income", name: "Income", type: "threshold",
    conditions: [{ field: "income", operator: "gte", value: 30000 }],
    action: "reject",
  };
  const empRule: Rule = {
    id: "emp", name: "Employment", type: "conditional",
    conditions: [{ field: "employed", operator: "eq", value: true }],
    action: "continue",
  };

  it("happy path — all pass → finalAction approve", () => {
    const result = evaluateRules(
      [ageRule, incomeRule, empRule],
      { age: 30, income: 50000, employed: true }
    );
    expect(result.passed).toBe(true);
    expect(result.finalAction).toBe("approve");
    expect(result.results).toHaveLength(3);
  });

  it("first rule fails → short-circuits on reject action", () => {
    const result = evaluateRules(
      [ageRule, incomeRule, empRule],
      { age: 15, income: 50000, employed: true }
    );
    expect(result.passed).toBe(false);
    expect(result.finalAction).toBe("reject");
    // should stop after first failure
    expect(result.results).toHaveLength(1);
  });

  it("second rule fails → reject", () => {
    const result = evaluateRules(
      [ageRule, incomeRule, empRule],
      { age: 30, income: 10000, employed: true }
    );
    expect(result.passed).toBe(false);
    expect(result.finalAction).toBe("reject");
  });

  it("manual_review action fires when rule condition passes (high-value routing)", () => {
    // Semantics: "if amount > 50000, route to manual review"
    // The condition PASSING is the trigger — high-value requests need human review
    const manualRule: Rule = {
      id: "high-val", name: "High Value", type: "threshold",
      conditions: [{ field: "amount", operator: "gt", value: 50000 }],
      action: "manual_review",
    };
    const result = evaluateRules([manualRule], { amount: 75000 });
    // amount 75000 > 50000 → condition passes → action fires → manual_review
    expect(result.finalAction).toBe("manual_review");
    expect(result.passed).toBe(true);
  });

  it("manual_review action also fires when high-value rule condition fails (engine always uses action)", () => {
    const manualRule: Rule = {
      id: "high-val", name: "High Value", type: "threshold",
      conditions: [{ field: "amount", operator: "gt", value: 50000 }],
      action: "manual_review",
    };
    // amount below threshold → condition fails → rule.action still fires → manual_review
    // Engine applies the rule's declared action regardless of pass/fail direction
    const result = evaluateRules([manualRule], { amount: 10000 });
    expect(result.finalAction).toBe("manual_review");
    expect(result.passed).toBe(false); // rule failed (amount not > 50000)
  });

  it("manual_review triggered on rule failure", () => {
    const manualRule: Rule = {
      id: "clean-history", name: "No Prior Claims", type: "mandatory",
      conditions: [{ field: "priorClaims", operator: "lte", value: 2 }],
      action: "manual_review",
      errorMessage: "Too many prior claims — manual review required",
    };
    const result = evaluateRules([manualRule], { priorClaims: 5 });
    expect(result.passed).toBe(false);
    expect(result.finalAction).toBe("manual_review");
  });

  it("empty rules list → approve", () => {
    const result = evaluateRules([], { anything: true });
    expect(result.passed).toBe(true);
    expect(result.finalAction).toBe("approve");
  });

  it("all conditions must pass (AND logic) in a single rule", () => {
    const rule: Rule = {
      id: "r", name: "Multi", type: "mandatory",
      conditions: [
        { field: "age", operator: "gte", value: 18 },
        { field: "income", operator: "gte", value: 30000 },
      ],
      action: "reject",
    };
    // First condition passes, second fails → rule fails
    const result = evaluateRules([rule], { age: 25, income: 10000 });
    expect(result.passed).toBe(false);
    expect(result.results[0].conditionResults[1].passed).toBe(false);
  });
});
