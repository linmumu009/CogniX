"""Independent acceptance criteria. Never trust a producer's count or file list."""

from __future__ import annotations

import re
from pathlib import Path, PurePosixPath

from .files import Data, Tree, digest, encoded, pages, require


def links(tree: Tree) -> list[list[str]]:
    """Check the experiment's plain inline Markdown page references, never fetch URLs."""
    edges = []
    size = 2
    for name, data in tree.items():
        text = data.decode("utf-8")
        found = re.findall(r"\]\(([^()\s]+)\)", text)
        require(len(found) == text.count("]("), "只支持普通 Markdown 页面引用")
        for target in found:
            require(
                not target.startswith("/")
                and target.endswith(".md")
                and not any(ch in target for ch in "\\:%?#"),
                "不支持外部地址、锚点或编码链接",
            )
            stack = list(PurePosixPath(name).parent.parts)
            for part in target.split("/"):
                if part == "..":
                    require(stack, "链接超出文档树")
                    stack.pop()
                elif part not in ("", "."):
                    stack.append(part)
            dest = "/".join(stack)
            require(dest in tree, f"失效链接 {name} → {dest}")
            edge = [name, dest]
            size += len(encoded(edge)) + 1
            require(size <= 256 * 1024, "引用清单超出 256 KiB")
            edges.append(edge)
    return edges


def inspect(original: Path, candidate: Path, job: Data) -> Data:
    """Reopen both trees, match every relative path and byte, then resolve all links."""
    expected = pages(original)
    actual = pages(candidate)
    require(set(expected) == set(job["index"]), "原件范围已变化")
    require(set(actual) == set(expected), "副本缺页、额外多页或路径不符")
    checked = {}
    for path, source in expected.items():
        require(digest(source) == job["index"][path], f"原件内容变化 {path}")
        require(source == actual[path], f"副本内容不符 {path}")
        checked[path] = digest(actual[path])
    edges = links(actual)
    require(edges == job["links"], "引用关系不符")
    return {"paths": checked, "links": edges, "count": len(actual)}
