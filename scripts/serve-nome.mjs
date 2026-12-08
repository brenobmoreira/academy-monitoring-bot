// Mesmo servidor do `make serve`, na porta que o Portless entrega (8080 sem ele).
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const pasta = fileURLToPath(new URL("../services/agent/", import.meta.url));
const porta = process.env.PORT || "8080";
const filho = spawn(
  "uv",
  ["run", "--frozen", "uvicorn", "agent.asgi:app", "--host", "127.0.0.1", "--port", porta],
  { cwd: pasta, stdio: "inherit" },
);
process.on("SIGINT", () => {});
filho.on("error", (erro) => {
  console.error(`Não consegui rodar o uv: ${erro.message}`);
  process.exit(1);
});
filho.on("exit", (codigo) => process.exit(codigo ?? 1));
