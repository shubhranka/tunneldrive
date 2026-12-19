// TunnelDrive for VS Code: a "TunnelDrive" terminal in the terminal panel's
// dropdown, drawn as text, on a sidecar running the app's backend.

import * as vscode from "vscode";
import { Backend } from "./backend.ts";
import { Settings } from "./settings.ts";
import { PROFILE_ID, Terminals, startFolder } from "./terminal.ts";

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("TunnelDrive", { log: true });
  const backend = new Backend(context, output);
  const settings = new Settings(backend);
  const terminals = new Terminals(backend, () => settings.view);

  const fail = async (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    output.error(message);
    if ((await vscode.window.showErrorMessage(message, "Show Log")) === "Show Log") output.show();
  };
  const newTerminal = (cwd?: string) => {
    // Settings decide whether a terminal may contact the AI; load them alongside.
    settings.refresh().catch(fail);
    return terminals.options(cwd);
  };

  context.subscriptions.push(
    output,
    backend,
    terminals,
    backend.onDidStop(({ crashed }) => {
      if (crashed) output.warn("backend stopped; TunnelDrive terminals ended");
    }),
    vscode.window.registerTerminalProfileProvider(PROFILE_ID, {
      provideTerminalProfile: () => new vscode.TerminalProfile(newTerminal(startFolder())),
    }),
    vscode.commands.registerCommand("tunneldrive.newTerminal", () => {
      vscode.window.createTerminal(newTerminal(startFolder())).show();
    }),
    vscode.commands.registerCommand("tunneldrive.aiSettings", () => settings.edit().catch(fail)),
    vscode.commands.registerCommand("tunneldrive.undoFix", async () => {
      const session = terminals.active();
      if (!session) {
        vscode.window.showInformationMessage("The active terminal isn't a TunnelDrive one.");
        return;
      }
      vscode.window.showInformationMessage(await session.undoFix());
    }),
    vscode.commands.registerCommand("tunneldrive.restartBackend", async () => {
      try {
        const ready = await (await backend.restart()).ready;
        await settings.refresh();
        vscode.window.showInformationMessage(`TunnelDrive backend ${ready.version} restarted.`);
      } catch (error) {
        await fail(error);
      }
    }),
    vscode.commands.registerCommand("tunneldrive.showLog", () => output.show()),
  );
}

export function deactivate(): void {}
