"""Rebuild reader text from the local npm cache. Never extract an archive or run upstream JS."""

from base64 import b64decode
from hashlib import sha256, sha512
import io
import json
from pathlib import Path
import tarfile


HERE = Path(__file__).resolve().parent
CACHE = HERE.parents[1] / "runs/npm-cache/_cacache"
# package, version, repo, member, notice, port
SPECS = {
    "t1": ("toidentifier", "1.0.1", "component/toidentifier", "index.js", "LICENSE",
           "完整 CommonJS 原文。"),
    "t2": ("strip-final-newline", "4.0.0", "sindresorhus/strip-final-newline", "index.js", "license",
           "保留字符串及字节两条路径。移除 ESM 导出，外层转换 ASCII 字节并统一返回字符串。"),
    "t3": ("js-yaml", "4.3.3", "nodeca/js-yaml", "lib/type/int.js", "LICENSE",
           "提取整数词法判断及构造函数，省去类型注册，非法值返回 null，负零归零。"),
    "t4": ("turndown", "7.2.5", "mixmark-io/turndown", "lib/turndown.cjs.js", "LICENSE",
           "提取 repeat 和 fencedCodeBlock 规则，以普通对象提供代码文本及类名，直接调用 replacement。"),
    "t5": ("@babel/code-frame", "7.29.20", "babel/babel", "lib/index.js", "LICENSE",
           "提取 getMarkerLines 和 codeFrameColumns，固定无颜色模式，组装单行选区和上下文。"),
    "t6": ("fuzzysort", "4.0.2", "farzher/fuzzysort", "fuzzysort.js", "LICENSE",
           "提取 highlight，删除未启用的键得分筛选，保留数字排序及连续匹配。入口过滤越界和重复位置。"),
    "t7": ("minisearch", "7.3.0", "lucaong/minisearch", "dist/es/SearchableMap.js", "LICENSE.txt",
           "提取压缩前缀树建路、模糊查询和递归，外层按输入词首次出现顺序输出命中及距离。"),
    "t8": ("xmlchars", "2.2.0", "lddubeau/xmlchars", "xml/1.0/ed5.js", "LICENSE",
           "提取 XML 1.0 第五版的两项名称字符判断，按码点检查名称或名称字符序列。"),
}


def port(task, s):
    def block(start, stop):
        pos = s.index(start)
        return s[pos:s.index(stop, pos)].rstrip()

    if task == "t1":
        return s
    if task == "t2":
        return s.replace("export default ", "").rstrip() + """

module.exports = ({text, binary}) => {
  if (!binary) return stripFinalNewline(text);
  const bytes = Uint8Array.from(text, c => c.charCodeAt(0));
  return String.fromCharCode(...stripFinalNewline(bytes));
};
"""
    if task == "t3":
        return block("function isHexCode", "function isInteger") + """

module.exports = text => resolveYamlInteger(text) ? (constructYamlInteger(text) || 0) : null;
"""
    if task == "t4":
        return (block("function repeat(", "function trimLeadingNewlines") +
                "\n\nconst rules = {};\n" + block("rules.fencedCodeBlock =", "rules.horizontalRule =") + """

module.exports = ({code, language, fence}) => {
  const node = {firstChild: {
    textContent: code,
    getAttribute: () => language ? 'language-' + language : ''
  }};
  return rules.fencedCodeBlock.replacement('', node, {fence});
};
""")
    if task == "t5":
        frame = block("const NEWLINE = ", "function index (rawLines")
        frame = frame.replace("opts.forceColor || isColorSupported() && opts.highlightCode", "false")
        frame = frame.replace("getDefs(shouldHighlight)", "{gutter: plain, marker: plain, message: plain, reset: plain}")
        frame = frame.replace("shouldHighlight ? highlight(rawLines) : rawLines", "rawLines")
        return "const plain = s => s;\n" + frame + r"""

module.exports = ({before, prefix, token, after, first}) => {
  const source = [...before, prefix + token, ...after].join('\n');
  const line = first + before.length;
  const column = 1 + prefix.length;
  const loc = {start: {line, column}, end: {line, column: column + token.length}};
  return codeFrameColumns(source, loc, {startLine: first});
};
"""
    if task == "t6":
        core = block("export function highlight(", "export function score(")
        core = core.replace("export function", "function")
        core = "\n".join(l for l in core.splitlines() if "normalizeScore(" not in l)
        return core + """

module.exports = ({text, indexes, style}) => {
  const positions = [...new Set(indexes.filter(i => i < text.length))];
  const [open, close] = style === 'square' ? ['[', ']'] : ['«', '»'];
  return highlight({target: text, _indexes: positions}, open, close);
};
"""
    if task == "t7":
        return (block("const LEAF = ", "/**") + "\n\n" +
                block("const fuzzySearch = ", "/* eslint-disable no-labels */") + "\n\n" +
                block("const createPath = ", "const remove = ") + """

module.exports = ({words, query, limit}) => {
  const index = new Map();
  const terms = [...new Set(words)];
  for (const word of terms) createPath(index, word).set(LEAF, word);
  const found = fuzzySearch(index, query, limit);
  return terms.filter(word => found.has(word)).map(word => [word, found.get(word)[1]]);
};
""")
    if task == "t8":
        return (block("function isNameStartChar(", "exports.isNameStartChar =") + "\n\n" +
                block("function isNameChar(", "exports.isNameChar =") + """

module.exports = ({text, mode}) => text.length > 0 && Array.from(text).every((ch, i) => {
  const cp = ch.codePointAt(0);
  return mode === 'name' && i === 0 ? isNameStartChar(cp) : isNameChar(cp);
});
""")
    raise ValueError(task)


def cached():
    wanted = {f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{v}.tgz": task
              for task, (name, v, *_) in SPECS.items()}
    pins = {}
    for path in (CACHE / "index-v5").rglob("*"):
        if not path.is_file():
            continue
        for line in path.read_bytes().splitlines():
            if b".tgz" not in line or b"\t" not in line:
                continue
            entry = json.loads(line.split(b"\t", 1)[1])
            url = entry["key"].split("https://registry.npmjs.org/")[-1]
            task = wanted.get("https://registry.npmjs.org/" + url)
            if task and entry.get("integrity", "").startswith("sha512-"):
                pin = entry["integrity"]
                if pin != pins.setdefault(task, pin):
                    raise ValueError(f"Conflicting package checksums for {task}")
    return pins


def recover(task, integrity):
    name, version, repo, path, license_path, changes = SPECS[task]
    digest = b64decode(integrity.removeprefix("sha512-"), validate=True).hex()
    blob = (CACHE / "content-v2/sha512" / digest[:2] / digest[2:4] / digest[4:]).read_bytes()
    if sha512(blob).hexdigest() != digest:
        raise ValueError(task + " cache content mismatch")
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
        def member(key):
            m = archive.getmember("package/" + key)
            if not m.isfile() or m.size > 400000:
                raise ValueError("Not a small regular file")
            return archive.extractfile(m).read()
        manifest = json.loads(member("package.json"))
        source, notice = member(path), member(license_path)
    if (manifest["name"], manifest["version"], manifest["license"]) != (name, version, "MIT"):
        raise ValueError(task + " package identity")
    if repo not in str(manifest["repository"]) or b"Permission is hereby granted" not in notice:
        raise ValueError(task + " repository or notice")
    js = port(task, source.decode("utf-8").replace("\r\n", "\n"))
    license_file = f"licenses/{task}.txt"
    reader = dict(source=js, origin=f"{repo} · {name}@{version} · {path} · MIT ({license_file})。{changes}")
    meta = dict(repo=repo, package=name, version=version, integrity=integrity, member=path,
                sha256=sha256(source).hexdigest(), license="MIT", license_member=license_path,
                notice_sha256=sha256(notice).hexdigest(), local=license_file, changes=changes,
                reader_sha256=sha256(js.encode()).hexdigest())
    return reader, meta, notice
