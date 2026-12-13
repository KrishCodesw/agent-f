import type { ConnectorPoliciesSchema } from "./schemas.js";
import type { z } from "zod";

export type ToolPolicy = z.infer<typeof ConnectorPoliciesSchema>["policies"][number];

export class PolicyEngine {
  constructor(private policies: ToolPolicy[] = []) {}

  replace(policies: ToolPolicy[]): void {
    this.policies = [...policies];
  }

  evaluate(agentId: string, toolName: string): "allow" | "ask" | "deny" {
    const matching = this.policies.filter((policy) => matches(policy.toolPattern, toolName));
    const scoped = matching.filter((policy) => policy.agentId === agentId).sort((a, b) => a.priority - b.priority);
    const global = matching.filter((policy) => policy.agentId === null).sort((a, b) => a.priority - b.priority);
    return scoped[0]?.decision ?? global[0]?.decision ?? "ask";
  }
}

function matches(pattern: string, toolName: string): boolean {
  const escaped = pattern.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "i").test(toolName);
}
