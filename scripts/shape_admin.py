"""Operational CLI for managing multi-user accounts in the Shape Pilot SQLite database."""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
from contextlib import suppress
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[1]
_AGENT_SRC = _REPO_ROOT / "services" / "agent" / "src"
if str(_AGENT_SRC) not in sys.path:
    sys.path.insert(0, str(_AGENT_SRC))

from agent import progress_photos  # noqa: E402
from agent.storage.sqlite_store import SqliteShapeStore  # noqa: E402

_ADMIN_FALLBACK_PEPPER = "shape-admin-cli-non-session-pepper"


def _open_store(db_path: Path, pepper_env: str) -> SqliteShapeStore:
    pepper = os.getenv(pepper_env, "").strip()
    if len(pepper) < 16:
        pepper = _ADMIN_FALLBACK_PEPPER
    return SqliteShapeStore(db_path, pepper)


def _resolve_secret(code_stdin: bool) -> tuple[str, bool]:
    """Return (secret, was_generated). Never logs the secret."""
    if code_stdin:
        raw = sys.stdin.read().strip()
        if not raw:
            raise ValueError("empty secret provided on stdin")
        return raw, False
    return secrets.token_urlsafe(24), True


def _write_code_file(path: Path, secret: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    fd = os.open(path, flags, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(secret + "\n")
    finally:
        with suppress(OSError):
            os.chmod(path, 0o600)


def cmd_create_user(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    secret, generated = _resolve_secret(args.code_stdin)
    user = store.create_user(args.slug, args.name, secret, timezone=args.timezone)
    if args.code_file:
        _write_code_file(args.code_file, secret)
    output: dict[str, object] = {
        "action": "create-user",
        "id": user.id,
        "slug": user.slug,
        "display_name": user.display_name,
        "timezone": user.timezone,
        "is_active": user.is_active,
    }
    if args.code_file:
        output["code_file"] = str(args.code_file)
    elif generated:
        output["generated_code"] = secret
    print(json.dumps(output, ensure_ascii=False))
    return 0


def cmd_rotate_secret(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    secret, generated = _resolve_secret(args.code_stdin)
    user = store.rotate_user_secret(args.slug, secret, revoke_sessions=not args.keep_sessions)
    if args.code_file:
        _write_code_file(args.code_file, secret)
    output: dict[str, object] = {
        "action": "rotate-secret",
        "id": user.id,
        "slug": user.slug,
        "sessions_revoked": not args.keep_sessions,
    }
    if args.code_file:
        output["code_file"] = str(args.code_file)
    elif generated:
        output["generated_code"] = secret
    print(json.dumps(output, ensure_ascii=False))
    return 0


def cmd_deactivate_user(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    active = bool(args.reactivate)
    user = store.set_user_active(args.slug, active)
    print(
        json.dumps(
            {
                "action": "reactivate-user" if active else "deactivate-user",
                "id": user.id,
                "slug": user.slug,
                "is_active": user.is_active,
            },
            ensure_ascii=False,
        )
    )
    return 0


def cmd_list_users(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    users = [
        {
            "id": u.id,
            "slug": u.slug,
            "display_name": u.display_name,
            "timezone": u.timezone,
            "is_active": u.is_active,
            "created_at": u.created_at,
            "updated_at": u.updated_at,
        }
        for u in store.list_users()
    ]
    print(json.dumps({"users": users}, ensure_ascii=False, indent=2))
    return 0


def cmd_export_user(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    user = store.get_user_by_slug(args.slug)
    if user is None:
        print(json.dumps({"error": f"user not found: {args.slug}"}, ensure_ascii=False), file=sys.stderr)
        return 1
    dump = store.export_user_data(user.id)
    serialized = json.dumps(dump, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(serialized + "\n", encoding="utf-8")
        print(json.dumps({"action": "export-user", "slug": user.slug, "output": str(args.output)}))
    else:
        print(serialized)
    return 0


def cmd_create_invite(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    expires_in_days = None if args.days == 0 else args.days
    raw_code, info = store.create_beta_invite(
        max_uses=args.max_uses,
        expires_in_days=expires_in_days,
        note=args.note,
        custom_code=args.code,
    )
    output: dict[str, object] = {
        "action": "create-invite",
        "id": info["id"],
        "code": raw_code,
        "link": f"/shape/#invite={raw_code}",
        "prefix": info["codePrefix"],
        "uses": f"{info['usesCount']}/{info['maxUses']}",
        "max_uses": info["maxUses"],
        "uses_count": info["usesCount"],
        "expires_at": info["expiresAt"],
        "note": info["note"],
    }
    print(json.dumps(output, ensure_ascii=False))
    return 0


def cmd_list_invites(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    invites = [
        {
            "id": inv["id"],
            "prefix": inv["codePrefix"],
            "uses": f"{inv['usesCount']}/{inv['maxUses']}",
            "uses_count": inv["usesCount"],
            "max_uses": inv["maxUses"],
            "expires_at": inv["expiresAt"],
            "revoked_at": inv["revokedAt"],
            "active": inv["active"],
            "note": inv["note"],
        }
        for inv in store.list_beta_invites(include_inactive=bool(args.all))
    ]
    print(json.dumps({"invites": invites}, ensure_ascii=False, indent=2))
    return 0


def cmd_revoke_invite(args: argparse.Namespace) -> int:
    store = _open_store(args.db, args.pepper_env)
    revoked = store.revoke_beta_invite(args.id)
    if not revoked:
        print(
            json.dumps({"error": f"active invite not found: {args.id}"}, ensure_ascii=False), file=sys.stderr
        )
        return 1
    print(json.dumps({"action": "revoke-invite", "id": args.id, "revoked": True}, ensure_ascii=False))
    return 0


def cmd_purge_photos(args: argparse.Namespace) -> int:
    """Delete a user's progress photos for good: files on disk and rows. Reactivating the account
    does not bring them back; backups keep them until their snapshots rotate out."""
    if not args.confirm:
        print(json.dumps({"error": "purge-photos is irreversible: pass --confirm"}), file=sys.stderr)
        return 1
    raw = args.photos_dir or os.getenv("SHAPE_PHOTOS_DIR", "").strip()
    if not raw:
        print(json.dumps({"error": "pass --photos-dir or set SHAPE_PHOTOS_DIR"}), file=sys.stderr)
        return 1
    store = _open_store(args.db, args.pepper_env)
    user = store.get_user_by_slug(args.slug)
    if user is None:
        print(json.dumps({"error": f"user not found: {args.slug}"}, ensure_ascii=False), file=sys.stderr)
        return 1
    try:
        storage = progress_photos.PhotoStorage.open(str(raw), create=False)
    except progress_photos.PhotoDirError as exc:
        print(json.dumps({"error": f"photos directory refused: {exc}"}), file=sys.stderr)
        return 1
    with store.connect() as db:
        rows = db.execute("SELECT COUNT(*) FROM progress_photos WHERE user_id = ?", (user.id,)).fetchone()[0]
    if rows and not storage.user_dir(user.id).is_dir():  # the wrong directory would leave the files behind
        print(
            json.dumps({"error": "the user has photos but no folder in --photos-dir: check the path"}),
            file=sys.stderr,
        )
        return 1
    purge = progress_photos.delete_all_photos(store, storage, user.id)
    print(
        json.dumps(
            {
                "action": "purge-photos",
                "slug": user.slug,
                "photos": purge.photos,
                "files": purge.files,
                "failed": purge.failed,
            }
        )
    )
    return 1 if purge.failed else 0


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--db", type=Path, default=argparse.SUPPRESS, help="Path to SQLite database file")
    common.add_argument(
        "--pepper-env",
        default=argparse.SUPPRESS,
        help="Environment variable holding session pepper (default: SHAPE_SESSION_PEPPER)",
    )

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=None, help="Path to SQLite database file")
    parser.add_argument(
        "--pepper-env",
        default="SHAPE_SESSION_PEPPER",
        help="Environment variable holding session pepper (default: SHAPE_SESSION_PEPPER)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_create = sub.add_parser("create-user", parents=[common], help="Create a new user account")
    p_create.add_argument("--slug", required=True, help="Unique user slug (2-32 lowercase chars)")
    p_create.add_argument("--name", required=True, help="Display name")
    p_create.add_argument("--timezone", default="America/Sao_Paulo", help="IANA timezone")
    p_create.add_argument("--code-stdin", action="store_true", help="Read access code from stdin")
    p_create.add_argument("--code-file", type=Path, help="Write access code to file (0600)")
    p_create.set_defaults(func=cmd_create_user)

    p_rotate = sub.add_parser("rotate-secret", parents=[common], help="Rotate a user's access code")
    p_rotate.add_argument("--slug", required=True, help="Target user slug")
    p_rotate.add_argument("--code-stdin", action="store_true", help="Read new access code from stdin")
    p_rotate.add_argument("--code-file", type=Path, help="Write new access code to file (0600)")
    p_rotate.add_argument("--keep-sessions", action="store_true", help="Do not revoke active sessions")
    p_rotate.set_defaults(func=cmd_rotate_secret)

    p_deact = sub.add_parser(
        "deactivate-user", parents=[common], help="Deactivate (or reactivate) a user account"
    )
    p_deact.add_argument("--slug", required=True, help="Target user slug")
    p_deact.add_argument("--reactivate", action="store_true", help="Reactivate instead of deactivating")
    p_deact.set_defaults(func=cmd_deactivate_user)

    p_list = sub.add_parser("list-users", parents=[common], help="List all user accounts")
    p_list.set_defaults(func=cmd_list_users)

    p_export = sub.add_parser("export-user", parents=[common], help="Export all data for one user as JSON")
    p_export.add_argument("--slug", required=True, help="Target user slug")
    p_export.add_argument("--output", type=Path, help="Write export JSON to file instead of stdout")
    p_export.set_defaults(func=cmd_export_user)

    p_create_inv = sub.add_parser("create-invite", parents=[common], help="Create a closed-beta invite code")
    p_create_inv.add_argument(
        "--max-uses", type=int, default=1, help="Maximum redemptions (1-1000, default: %(default)s)"
    )
    p_create_inv.add_argument(
        "--days", type=int, default=7, help="Expiration in days (default: %(default)s, 0 for no expiration)"
    )
    p_create_inv.add_argument("--note", default="", help="Optional admin note (up to 80 chars)")
    p_create_inv.add_argument("--code", default=None, help="Optional custom code (10-32 [A-Z0-9_-])")
    p_create_inv.set_defaults(func=cmd_create_invite)

    p_list_inv = sub.add_parser("list-invites", parents=[common], help="List closed-beta invites")
    p_list_inv.add_argument(
        "--all", action="store_true", help="Include revoked, expired, and exhausted invites"
    )
    p_list_inv.set_defaults(func=cmd_list_invites)

    p_revoke_inv = sub.add_parser("revoke-invite", parents=[common], help="Revoke a closed-beta invite")
    p_revoke_inv.add_argument("--id", required=True, help="Invite UUID to revoke")
    p_revoke_inv.set_defaults(func=cmd_revoke_invite)

    p_purge = sub.add_parser(
        "purge-photos", parents=[common], help="Delete all progress photos of a user (files and rows)"
    )
    p_purge.add_argument("--slug", required=True, help="Target user slug")
    p_purge.add_argument(
        "--photos-dir", type=Path, default=None, help="Photos directory (default: SHAPE_PHOTOS_DIR)"
    )
    p_purge.add_argument("--confirm", action="store_true", help="Required: the deletion is irreversible")
    p_purge.set_defaults(func=cmd_purge_photos)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.db is None:
        parser.error("the following arguments are required: --db")
    try:
        return int(args.func(args))
    except (ValueError, KeyError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
