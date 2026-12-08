// `npm run serve:nome`: o servidor do `make serve` com endereço por nome (Portless), só no modo seguro:
// HTTP na porta 1355, sem certificado, sem arquivo hosts, sem administrador e sem expor na rede.
// `make serve` continua igual. Para desligar o proxy: `npm run serve:nome:parar`.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PORTA = 1355;
// Servidor deste projeto.
const SERVIDOR = ["node", "scripts/serve-nome.mjs"];

const MODO_SEGURO = {
  PORTLESS_HTTPS: "0",
  PORTLESS_PORT: String(PORTA),
  PORTLESS_TLD: "localhost",
  PORTLESS_WILDCARD: "0",
  PORTLESS_SYNC_HOSTS: "0",
  PORTLESS_LAN: "0",
  PORTLESS_UNPRIVILEGED: "0",
  PORTLESS_TAILSCALE: "0",
  PORTLESS_FUNNEL: "0",
  PORTLESS_NGROK: "0",
  PORTLESS_CLOUDFLARE: "0",
  PORTLESS_NETBIRD: "0",
};

// Nada de PORTLESS_* herdado (só `PORTLESS=0`, que desliga o proxy). O estado fica numa pasta
// própria, assim o Portless não procura nem reaproveita proxies de outras instalações.
export function ambienteSeguro(env, casa = homedir()) {
  const limpo = Object.fromEntries(
    Object.entries(env).filter(([nome]) => !nome.toUpperCase().startsWith("PORTLESS_")),
  );
  return { ...limpo, PORTLESS_STATE_DIR: join(casa, ".portless-seguro"), ...MODO_SEGURO };
}

function temChavePortless(arquivo) {
  try {
    return "portless" in JSON.parse(readFileSync(arquivo, "utf8"));
  } catch {
    return false;
  }
}

// Argumentos (`--host`, `--port`) e arquivos de configuração (`appPort`) furariam o modo seguro.
export function motivoDeRecusa(args, pasta) {
  if (args.length) {
    return `serve:nome não aceita argumentos (recebeu ${args.join(" ")}). Use make serve.`;
  }
  for (let atual = pasta; ; atual = dirname(atual)) {
    for (const nome of ["portless.json", ".config/portless.json"]) {
      const arquivo = join(atual, nome);
      if (existsSync(arquivo)) return `Configuração do Portless não é aceita: ${arquivo}`;
    }
    const pacote = join(atual, "package.json");
    if (temChavePortless(pacote)) return `Chave "portless" não é aceita: ${pacote}`;
    if (dirname(atual) === atual) return null;
  }
}

// Quem escuta a porta, em todos os endereços IPv4 e IPv6. Escuta = endereço remoto zerado
// (não depende do idioma do Windows).
export function lerNetstat(texto, porta) {
  return texto
    .split("\n")
    .map((linha) => linha.trim().split(/\s+/))
    .filter(([proto, local, remoto]) => proto === "TCP" && /^(0\.0\.0\.0|\[::\]):0$/.test(remoto))
    .filter(([, local]) => local.endsWith(`:${porta}`))
    .map(([, local, , , pid]) => ({ endereco: local.slice(0, local.lastIndexOf(":")), pid: Number(pid) }));
}

function ouvintesDaPorta(porta) {
  if (process.platform !== "win32") {
    throw new Error("serve:nome só foi preparado para Windows. Use make serve.");
  }
  const netstat = join(process.env.SystemRoot ?? "C:/Windows", "System32", "netstat.exe");
  const texto = ["TCP", "TCPv6"]
    .map((protocolo) => execFileSync(netstat, ["-ano", "-p", protocolo], { encoding: "utf8" }))
    .join("\n");
  return lerNetstat(texto, porta);
}

function ler(arquivo) {
  return existsSync(arquivo) ? readFileSync(arquivo, "utf8").trim() : null;
}

function portaDivergente(porta, estado) {
  const guardada = ler(join(estado, "proxy.port"));
  if (guardada === null || guardada === String(porta)) return null;
  return `O estado aponta para a porta ${guardada}, não ${porta}. Apague ${estado}.`;
}

// O proxy só é "nosso" se este estado registrou a porta e o processo que a escuta, e ele
// responde como Portless.
async function naoIdentificado(porta, estado, ouvintes) {
  const pid = Number(ler(join(estado, "proxy.pid")));
  const registrado = ler(join(estado, "proxy.port")) === String(porta);
  if (!registrado || ouvintes.some((ouvinte) => ouvinte.pid !== pid)) {
    return `A porta ${porta} está em uso por algo que não foi ligado por este comando.`;
  }
  for (const { endereco } of ouvintes) {
    const resposta = await fetch(`http://${endereco}:${porta}/`, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    }).catch(() => null);
    if (resposta?.headers.get("x-portless") !== "1") {
      return `O programa na porta ${porta} não é o Portless.`;
    }
  }
  return null;
}

// Confere o que já existe antes de o Portless registrar a rota.
export async function problemaNoProxy(porta, estado, ouvintes = ouvintesDaPorta(porta)) {
  for (const marca of ["proxy.tls", "proxy.lan", "proxy.unprivileged", "proxy.custom-cert"]) {
    if (existsSync(join(estado, marca))) {
      return `Estado inseguro (${marca}). Desligue o proxy e apague ${estado}.`;
    }
  }
  const divergente = portaDivergente(porta, estado);
  if (divergente) return divergente;
  if (!ouvintes.length) return null;
  const fora = ouvintes.find(({ endereco }) => !["127.0.0.1", "[::1]"].includes(endereco));
  if (fora) return `A porta ${porta} está aberta para a rede (${fora.endereco}).`;
  return naoIdentificado(porta, estado, ouvintes);
}

// Desliga exatamente o processo que acabou de ser conferido, sem procurar outro pela porta.
export async function parar(porta, estado, matar = process.kill) {
  const ouvintes = ouvintesDaPorta(porta);
  if (!ouvintes.length) return false;
  const problema = await naoIdentificado(porta, estado, ouvintes);
  if (problema) throw new Error(`${problema} Nada foi desligado.`);
  const { pid } = ouvintes[0];
  matar(pid);
  // O registro fica: outra cópia pode já ter ligado um proxy novo e escrito o dela por cima.
  // Registro velho não atrapalha, porque sem ninguém na porta o próximo início o sobrescreve.
  for (let tentativa = 0; tentativa < 50; tentativa++) {
    if (!ouvintesDaPorta(porta).some((ouvinte) => ouvinte.pid === pid)) return true;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`O proxy (processo ${pid}) não saiu da porta ${porta}.`);
}

// O Portless pode estar nesta pasta ou numa acima (workspaces).
export function acharPortless(pasta) {
  for (let atual = pasta; ; atual = dirname(atual)) {
    const cli = join(atual, "node_modules", "portless", "dist", "cli.js");
    if (existsSync(cli)) return cli;
    if (dirname(atual) === atual) return null;
  }
}

async function principal(args) {
  const env = ambienteSeguro(process.env);
  if (args.length === 1 && args[0] === "parar") {
    const parou = await parar(PORTA, env.PORTLESS_STATE_DIR);
    console.log(parou ? "Proxy desligado." : `Nada ligado na porta ${PORTA}.`);
    return;
  }
  // O npm roda o script na pasta do projeto, que pode não ser a deste arquivo.
  const pasta = process.cwd();
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("O Portless pede Node 24 ou mais novo. Use make serve.");
  }
  const cli = acharPortless(pasta);
  if (!cli) throw new Error("Portless não instalado neste projeto. Rode npm ci ou use make serve.");
  const problema =
    motivoDeRecusa(args, pasta) ?? (await problemaNoProxy(PORTA, env.PORTLESS_STATE_DIR));
  if (problema) throw new Error(problema);
  const filho = spawn(process.execPath, [cli, "run", ...SERVIDOR], { cwd: pasta, stdio: "inherit", env });
  process.on("SIGINT", () => {});
  filho.on("exit", (codigo) => process.exit(codigo ?? 1));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  principal(process.argv.slice(2)).catch((erro) => {
    console.error(erro.message);
    process.exit(1);
  });
}
