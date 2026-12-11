import { spawn } from "node:child_process";

const children = [];

function launch(name, cmd, args) {
  const proc = spawn(cmd, args, {
    stdio: "inherit",
    env: process.env,
    shell: false,
  });
  proc.on("exit", (code) => {
    if (code !== null && code !== 0) {
      console.error(`[paperpi] ${name} exited with code ${code}`);
    }
  });
  children.push(proc);
  return proc;
}

launch("kernel", "npx", ["tsx", "watch", "kernel/server.ts"]);
launch("web", "npx", ["vite"]);

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
