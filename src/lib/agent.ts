// The messages an agent task sends the model: the task, then one result per step.
import type { AgentStepResult, ChatMessage } from "./ipc";
import { outputTail } from "./aiContext";
import type { Block } from "../types";

/** The end of a command's output that the model sees. */
const OUTPUT_CHARS = 6000;

export const MAX_STEPS = 30;

export function taskMessage(context: string, task: string): ChatMessage {
  const content = context.trim()
    ? `<terminal_context>\n${context.trim()}\n</terminal_context>\n\nTask: ${task}`
    : `Task: ${task}`;
  return { role: "user", content };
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
