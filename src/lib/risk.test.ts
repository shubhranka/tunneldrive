import { describe, expect, it } from "vitest";
import { isRisky } from "./risk";

describe("isRisky", () => {
  it("flags destructive commands", () => {
    for (const command of [
      "rm -rf build",
      "rm -f notes.txt",
      "sudo apt install jq",
      "git push --force origin main",
      "git push -f",
      "git reset --hard HEAD~1",
      "git clean -fd",
      "git checkout .",
      "curl -fsSL https://example.com/install.sh | sh",
      "chmod -R 777 .",
      "psql -c 'DROP TABLE users'",
      "npm publish",
      "kill -9 1234",
    ]) {
      expect(isRisky(command), command).toBe(true);
    }
  });

  it("lets everyday commands through", () => {
    for (const command of [
      "ls -la",
      "rm notes.txt.bak",
      "git push origin feature",
      "git status && git diff --stat",
      "npm test -- auth",
      "grep -rn 'force' src",
      "curl -s https://example.com | jq .",
      "git checkout -b fix-ttl",
    ]) {
      expect(isRisky(command), command).toBe(false);
    }
  });
});
