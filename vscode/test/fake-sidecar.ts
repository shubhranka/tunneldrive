// Speaks the sidecar protocol for the client tests. FAKE_PROTOCOL sets the
// protocol it announces. Commands: echo (returns its args), fail, stream (two
// events on the channel, then replies), crash (exits with code 3).

import { createInterface } from "node:readline";

const send = (message: object) => process.stdout.write(JSON.stringify(message) + "\n");

send({ ready: { version: "0.0.0-fake", protocol: Number(process.env.FAKE_PROTOCOL ?? 1) } });

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, cmd, args, channel } = JSON.parse(line);
    switch (cmd) {
      case "echo":
      case "channel_close":
        return send({ id, ok: args });
      case "fail":
        return send({ id, error: "it failed" });
      case "stream":
        send({ channel, event: { n: 1 } });
        send({ channel, event: { n: 2 } });
        return send({ id, ok: null });
      case "crash":
        process.stderr.write("crashing\n");
        return process.exit(3);
      default:
        return send({ id, error: `unknown command ${cmd}` });
    }
  })
  .on("close", () => process.exit(0));
