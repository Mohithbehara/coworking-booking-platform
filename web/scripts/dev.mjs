import { spawn } from "node:child_process";

const args = process.argv.slice(2).flatMap(argument => {
  if (argument === "--strictPort") return [];
  return [argument.replace(/^--host(?==|$)/, "--hostname")];
});
const next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", ...args], { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => next.kill(signal));
next.on("exit", code => { process.exitCode = code ?? 1; });
