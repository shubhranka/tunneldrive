// Commands an agent may not run without asking, even when auto-run is on.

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

/** Whether a command looks destructive or hard to undo. */
export function isRisky(command: string): boolean {
  return RISKY.some((pattern) => pattern.test(command));
}
