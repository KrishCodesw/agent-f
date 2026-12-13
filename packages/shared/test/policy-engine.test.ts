import { describe, expect, it } from "vitest";
import { PolicyEngine } from "../src/policy-engine.js";

const agentId = "f47ac10b-58cc-4372-a567-0e02b2c3d480";

describe("PolicyEngine", () => {
  it("matches tool patterns without case sensitivity and defaults to ask", () => {
    const engine = new PolicyEngine([
      { agentId: null, toolPattern: "Read", decision: "allow", priority: 10 },
      { agentId: null, toolPattern: "mcp__agent-hub__*", decision: "allow", priority: 5 },
    ]);
    expect(engine.evaluate(agentId, "read")).toBe("allow");
    expect(engine.evaluate(agentId, "mcp__agent-hub__report_status")).toBe("allow");
    expect(engine.evaluate(agentId, "Bash")).toBe("ask");
  });

  it("uses agent policies before global policies and lower priority first", () => {
    const engine = new PolicyEngine([
      { agentId: null, toolPattern: "*", decision: "allow", priority: 0 },
      { agentId, toolPattern: "Bash", decision: "deny", priority: 40 },
      { agentId, toolPattern: "bash", decision: "ask", priority: 10 },
    ]);
    expect(engine.evaluate(agentId, "Bash")).toBe("ask");
    expect(engine.evaluate("f47ac10b-58cc-4372-a567-0e02b2c3d481", "Bash")).toBe("allow");
  });
});
