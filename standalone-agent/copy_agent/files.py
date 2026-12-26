"""Bounded file capabilities for the local copy experiment."""

from __future__ import annotations

import errno
import hashlib
import json
import os
import stat
import sys
import time
import unicodedata
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

from decision_agent.model import parse_json

Data = dict[str, Any]
Tree = dict[str, bytes]
MAX_PAGE = 256 * 1024
MAX_TREE = 2 * 1024 * 1024
MAX_FILES = 128
MAX_RECORD = 2 * 1024 * 1024


class Refusal(Exception):
    """Cannot prove a condition necessary to continue this copy."""


class Busy(Refusal):
    """A live owner holds the executor lock."""


def require(valid: object, why: str) -> None:
    if not valid:
        raise Refusal(why)


def encoded(value: object) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


def digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def stamp(value: object) -> str:
    return digest(encoded(value))


def check_node(path: Path, *, folder: bool) -> None:
    info = path.lstat()
    require(
        not stat.S_ISLNK(info.st_mode)
        and not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT,
        f"不接受链接或重解析点 {path.name}",
    )
    if folder:
        require(stat.S_ISDIR(info.st_mode), f"不是普通目录 {path.name}")
    else:
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, f"不是独立普通文件 {path.name}")


def directory(path: Path) -> Path:
    """Validate all ancestors before resolving, including Windows junctions."""
    absolute = Path(os.path.abspath(path))
    for node in (*reversed(absolute.parents), absolute):
        check_node(node, folder=True)
    return absolute.resolve(strict=True)


def contained(root: Path, path: Path) -> Path:
    require(
        path.is_absolute() and path != root and root in path.parents and ".." not in path.parts,
        "路径超出受控副本",
    )
    parent = root
    for part in path.relative_to(root).parts[:-1]:
        parent = parent / part
        check_node(parent, folder=True)
    if os.path.lexists(path):
        check_node(path, folder=stat.S_ISDIR(path.lstat().st_mode))
    require(root in path.resolve(strict=False).parents, "路径指向副本外部")
    return path


def read(path: Path, limit: int = MAX_RECORD) -> bytes:
    check_node(path, folder=False)
    with path.open("rb") as fp:
        data = fp.read(limit + 1)
    require(len(data) <= limit, f"文件超过读取上限 {path.name}")
    return data


def _flush_parent(path: Path) -> None:
    if os.name != "nt":
        fd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def write_new(path: Path, data: bytes, during_write: Callable[[], None] | None = None) -> None:
    with path.open("xb") as fp:
        if during_write is not None:
            # Make partial bytes observable to an independent recovery test.
            middle = len(data) // 2
            fp.write(data[:middle])
            fp.flush()
            during_write()
            data = data[middle:]
        fp.write(data)
        fp.flush()
        os.fsync(fp.fileno())
    _flush_parent(path)


def install(root: Path, source: Path, dest: Path) -> None:
    """In this single-writer namespace, publish one whole new version, never overwrite."""
    contained(root, source)
    contained(root, dest)
    require(not os.path.lexists(dest), f"目标已存在，拒绝覆盖 {dest.name}")
    os.rename(source, dest)
    _flush_parent(dest)
    if dest.parent != source.parent:
        _flush_parent(source)


def put_record(root: Path, path: Path, data: Data) -> None:
    temp = contained(root, root / "scratch" / uuid4().hex)
    payload = encoded({"data": data, "checksum": stamp(data)})
    require(len(payload) <= MAX_RECORD, "记录过大，无法安全重读")
    write_new(temp, payload)
    install(root, temp, path)


def record(root: Path, path: Path) -> Data:
    value = parse_json(read(contained(root, path)).decode())
    require(
        isinstance(value, dict)
        and isinstance(value.get("data"), dict)
        and value.get("checksum") == stamp(value["data"]),
        f"记录校验失败 {path.name}",
    )
    result: Data = value["data"]
    return result


def safe_name(name: str) -> None:
    forbidden = {"AUX", "NUL", "CON", "PRN", "CONIN$", "CONOUT$"}
    forbidden.update(f"{kind}{n}" for kind in ("COM", "LPT") for n in "0123456789¹²³")
    require(
        name.isprintable()
        and 0 < len(name) <= 100
        and name == name.strip()
        and not name.endswith(".")
        and not any(c in name for c in '<>:"/\\|?*')
        and name.split(".")[0].strip().upper() not in forbidden,
        "不安全的文件名",
    )


def pages(root: Path) -> Tree:
    """The supported corpus is a small tree of plain UTF-8 Markdown files."""
    result: Tree = {}
    seen: set[str] = set()
    total = 0

    def visit(folder: Path, depth: int) -> None:
        nonlocal total
        require(depth <= 8, "文档目录层级过深")
        check_node(folder, folder=True)
        for path in folder.iterdir():
            safe_name(path.name)
            rel = path.relative_to(root).as_posix()
            key = unicodedata.normalize("NFC", rel).casefold()
            require(key not in seen and len(seen) < 256, "文档路径冲突或目录项过多")
            seen.add(key)
            if stat.S_ISDIR(path.lstat().st_mode):
                visit(path, depth + 1)
                continue
            require(path.suffix == ".md" and len(result) < MAX_FILES, "只支持最多 128 个 .md 页面")
            content = read(path, MAX_PAGE)
            content.decode("utf-8")
            require(b"\0" not in content, "页面不是纯文本")
            total += len(content)
            require(total <= MAX_TREE, "文档总量超过 2 MiB")
            result[rel] = content

    visit(root, 0)
    return dict(sorted(result.items()))


def index(tree: Tree) -> dict[str, str]:
    return {name: digest(data) for name, data in sorted(tree.items())}


def identity(tree: Tree) -> str:
    return stamp(index(tree))


def make_pages(root: Path, tree: Tree, during_write: Callable[[], None] | None = None) -> None:
    """All names originate from checked input trees. Only create fresh files."""
    root.mkdir()
    for name, data in tree.items():
        parts = name.split("/")
        for piece in parts:
            safe_name(piece)
        path = root.joinpath(*parts)
        require(root in path.parents and name.endswith(".md"), "非法页面路径")
        path.parent.mkdir(parents=True, exist_ok=True)
        write_new(path, data, during_write)
        during_write = None


@contextmanager
def owner(root: Path) -> Iterator[None]:
    """Local cooperative single owner. OS releases this lock even on a hard kill."""
    path = contained(root, root / ".owner")
    check_node(path, folder=False)
    with path.open("r+b", buffering=0) as lock:
        try:
            if sys.platform == "win32":
                import msvcrt

                # A process can be gone before Windows has released its byte
                # ranges. Wait briefly for the real lock, never delete or steal it.
                deadline = time.monotonic() + 0.75
                while True:
                    try:
                        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                        break
                    except OSError as error:
                        if error.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                            raise
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise
                        time.sleep(min(0.025, remaining))
            else:
                import fcntl

                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as err:
            raise Busy("已有执行者，未接纳本次操作") from err
        yield
