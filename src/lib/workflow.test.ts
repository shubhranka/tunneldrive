import { describe, expect, it } from "vitest";
import { fillWorkflow, parseCommands, workflowParams } from "./workflow";

describe("workflows", () => {
  const commands = ["kubectl config use {{ env }}", "kubectl logs -f {{service}} -n {{env}}"];

  it("lists placeholders once, in order", () => {
    expect(workflowParams(commands)).toEqual(["env", "service"]);
    expect(workflowParams(["echo {{}} {{1x}} {not}"])).toEqual([]);
  });

  it("fills placeholders with the values as typed", () => {
    expect(fillWorkflow(commands, { env: "staging", service: "api gw" })).toEqual([
      "kubectl config use staging",
      "kubectl logs -f api gw -n staging",
    ]);
    expect(fillWorkflow(["echo {{x}}"], {})).toEqual(["echo {{x}}"]);
  });

  it("reads one command per line", () => {
    expect(parseCommands("  npm ci \n\n npm test\n")).toEqual(["npm ci", "npm test"]);
  });
});
