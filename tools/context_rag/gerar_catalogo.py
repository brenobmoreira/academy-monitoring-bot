"""Build a private catalog of the real Shape sources and refresh one index per client."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import unicodedata
from datetime import date, datetime
from pathlib import Path
from urllib.parse import quote

from client_config import IDENTITIES, ROOT
from context_rag import MAX_SOURCE, index

PUBLISHED = "origin/main"
SENSITIVE = {
    "e-mail": r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}",
    "chave privada": r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
    "token": r"\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}"
    r"|AIza[\w-]{30,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,}|\d{8,10}:[\w-]{35}"
    r"|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})",
    "segredo atribuído": r"(?i)\b(?:api[_-]?key|secret|token|password|senha)\b[\"']?\s*[:=]\s*"
    r"[\"']?(?=[\w/+-]*\d)[\w/+-]{16,}",
    "IP público": r"\b(?!127\.|0\.0\.0\.0)(?:\d{1,3}\.){3}\d{1,3}\b",
    "telefone": r"\+\d{2}[ -]?\(?\d{2}\)?[ -]?9?\d{4}[ -]?\d{4}\b",
}


def sensitive_kinds(text):
    return sorted(kind for kind, pattern in SENSITIVE.items() if re.search(pattern, text))


def source_id(prefix, relative):
    ascii_name = unicodedata.normalize("NFKD", relative.removesuffix(".md"))
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name.encode("ascii", "ignore").decode().lower())
    slug = f"{prefix}-{slug.strip('-')}"
    if len(slug) <= 64:
        return slug
    return f"{slug[:55]}-{hashlib.sha256(relative.encode()).hexdigest()[:8]}"


def read_screened(root, relative):
    contents = (root / relative).read_bytes().replace(b"\r\n", b"\n")
    if len(contents) > MAX_SOURCE:
        raise ValueError(f"{relative}: maior que o limite de {MAX_SOURCE} bytes")
    text = contents.decode("utf-8")
    if kinds := sensitive_kinds(text):
        raise ValueError(f"{relative}: possível dado sensível ({', '.join(kinds)}); nada gravado")
    return text, hashlib.sha256(contents).hexdigest()


def git(repo, *args):
    return subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True,
        encoding="utf-8",
        check=True,
        timeout=30,
    ).stdout.strip()


def repo_sources(repo):
    remote = git(repo, "remote", "get-url", "origin").removesuffix(".git")
    web = re.sub(r"^git@github\.com:", "https://github.com/", remote)
    documents = ["README.md"] + sorted(
        path.relative_to(repo).as_posix()
        for path in (repo / "docs").rglob("*.md")
        if path != repo / "docs" / "README.md"
    )
    for relative in documents:
        _, digest = read_screened(repo, relative)
        if git(repo, "status", "--porcelain", "--", relative):
            raise ValueError(f"{relative}: alteração sem commit; a revisão não pode ser citada")
        commit, committed = git(repo, "log", "-1", "--format=%H %cs", "--", relative).split()
        published = subprocess.run(
            ["git", "-C", str(repo), "merge-base", "--is-ancestor", commit, PUBLISHED],
            capture_output=True,
            timeout=30,
        )
        link = (
            f"{web}/blob/{commit}/{quote(relative)}"
            if published.returncode == 0 and web.startswith("https://")
            else (repo / relative).as_uri()
        )
        yield {
            "id": source_id("repo", relative),
            "projeto": "shape",
            "tipo": "documentacao",
            "raiz": "repo",
            "arquivo": relative,
            "revisao": commit,
            "data_fonte": committed,
            "link": link,
            "sha256": digest,
        }


def note_sources(vault, notes):
    for relative in notes:
        if not (vault / relative).resolve().is_relative_to(vault):
            raise ValueError(f"{relative}: fora do vault")
        text, digest = read_screened(vault, relative)
        updated = re.search(r"\A---\n(?:(?!---\n).*\n)*?updated: *(\d{4}-\d{2}-\d{2})", text)
        modified = datetime.fromtimestamp((vault / relative).stat().st_mtime).date()
        yield {
            "id": source_id("nota", Path(relative).name),
            "projeto": "shape",
            "tipo": "nota",
            "raiz": "vault",
            "arquivo": relative,
            "revisao": f"sha256-{digest[:12]}",
            "data_fonte": date.fromisoformat(updated[1]).isoformat()
            if updated
            else modified.isoformat(),
            "link": f"obsidian://open?vault={quote(vault.name)}&file={quote(relative, safe='')}",
            "sha256": digest,
        }


def build(repo, vault, notes, folder):
    repo, vault, folder = repo.resolve(), vault.resolve(), folder.resolve()
    if folder.is_relative_to(repo) or folder.is_relative_to(vault):
        raise ValueError("Grave o catálogo real fora do repositório e do vault")
    sources = [*repo_sources(repo), *note_sources(vault, notes)]
    ids = [source["id"] for source in sources]
    catalog = {
        "ambiente": "pc-teste",
        "raizes": {"repo": str(repo), "vault": str(vault)},
        "fontes": sources,
        "clientes": {**{identity: ids for identity in IDENTITIES.values()}, "restrito": []},
    }
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "context-rag.real.json"
    path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    indexes = {
        identity: index(path, folder / f"real-{identity}.sqlite3", identity, "shape")
        for identity in IDENTITIES.values()
    }
    return {"catalogo": str(path), "fontes": len(sources), "indices": indexes}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=ROOT)
    parser.add_argument("--vault", required=True, type=Path)
    parser.add_argument("--nota", action="append", default=[], help="caminho relativo ao vault")
    parser.add_argument("--pasta", required=True, type=Path, help="pasta privada de saída")
    args = parser.parse_args()
    try:
        summary = build(args.repo, args.vault, args.nota, args.pasta)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"{error}\n")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
