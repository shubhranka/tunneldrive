// Agent tasks: the conversation the model sees, as src/lib/agent.ts builds it in
// the app, and the commands that always need approval (src/lib/risk.ts).

import { outputTail, type Block } from "./context.ts";
import type { AgentStepResult, ChatMessage } from "./protocol.ts";

/** The end of a command's output that the model sees. */
const OUTPUT_CHARS = 6000;

export const MAX_STEPS = 30;

/** The task, after the terminal context. */
export function taskMessage(context: string, task: string): ChatMessage {
  const parts: string[] = [];
  if (context.trim()) parts.push(`<terminal_context>\n${context.trim()}\n</terminal_context>`);
  parts.push(`Task: ${task}`);
  return { role: "user", content: parts.join("\n\n") };
}

/** The model's step as it goes back into the conversation. */
export function stepMessage(step: AgentStepResult): ChatMessage {
  const { thought, action } = step;
  const { type, ...fields } = action;
  return { role: "assistant", content: JSON.stringify({ thought, action: type, ...fields }) };
}

export function commandResult(block: Block, cwd?: string): ChatMessage {
  const lines = [
    `Ran: ${block.command}`,
    `Exit code: ${block.exitCode}`,
    ...(cwd ? [`Current directory: ${cwd}`] : []),
    "<output>",
    outputTail(block.output, OUTPUT_CHARS) || "(no output)",
    "</output>",
  ];
  return { role: "user", content: lines.join("\n") };
}

export function editResult(paths: string[], error?: string): ChatMessage {
  return {
    role: "user",
    content: error
      ? `The edits couldn't be applied: ${error}\nLook at the file again before retrying.`
      : `Applied the edits to ${paths.join(", ")}.`,
  };
}

export const SKIPPED: ChatMessage = {
  role: "user",
  content: "The user skipped this step. Choose another way, or finish if there is none.",
};

const RISKY: RegExp[] = [
  /\brm\s+(-\w*[rRf]|--recursive|--force)/, // rm -r, rm -f, rm -rf
  /\bsudo\b|\bdoas\b/,
  /\bgit\s+push\b.*(\s-f\b|--force|\s\+\S)/,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-\w*f/,
  /\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/,
  /\bgit\s+branch\s+-D\b/,
  /\b(mkfs|fdisk|diskutil|shutdown|reboot|halt)\b/,
  /\bdd\s+.*\bof=/,
  /\b(chmod|chown)\s+-\w*R/,
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|fi)?sh\b/,
  /\bkill(all)?\s+-(9|KILL)\b/,
  /\b(drop|truncate)\s+(database|table|schema)\b/i,
  /\b(npm|yarn|pnpm|cargo)\s+publish\b/,
  /\bdocker\s+(system|volume|image)\s+prune\b/,
  /\bkubectl\s+delete\b/,
  /\bterraform\s+(apply|destroy)\b/,
  />\s*\/dev\/(sd|disk|nvme)/,
  /:\(\)\s*\{/, // fork bomb
];

/** Whether a command looks destructive or hard to undo; such steps always ask. */
export function isRisky(command: string): boolean {
  return RISKY.some((pattern) => pattern.test(command));
}
