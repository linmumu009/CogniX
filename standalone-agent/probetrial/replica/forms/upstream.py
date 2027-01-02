"""Read fixed npm cache members in memory. Never install, extract or execute a package."""

from base64 import b64decode
from hashlib import sha256, sha512
import io
import json
from pathlib import Path
import tarfile


HERE = Path(__file__).resolve().parent
CACHE = HERE.parents[2] / "runs/npm-cache/_cacache"
SPECS = {
    "f1": ("js-tokens", "4.0.0", "lydell/js-tokens", "index.js", "LICENSE",
           "保留原词法正则和 matchToToken，外层仅返回类型与原文，空串无词元。"),
    "f2": ("figures", "6.1.0", "sindresorhus/figures", "index.js", "license",
           "提取特殊符号表、回退表和 replaceSymbols。外层显式传入 fallback，移除平台检测和未变符号。"),
    "f3": ("vary", "1.1.2", "jshttp/vary", "index.js", "LICENSE",
           "提取字段名规则、append 和 parse，仅做字符串合并，去掉响应对象接口。"),
    "f4": ("negotiator", "1.1.0", "jshttp/negotiator", "lib/language.js", "LICENSE",
           "保留语言优先级和排序逻辑，将结构化偏好与固定可选项直接适配成已解析标签。"),
}


def adapt(task, s):
    if task == "f1":
        return s.rstrip() + """

module.exports = text => {
  if (!text) return [];
  const result = [];
  exports.default.lastIndex = 0;
  let match;
  while ((match = exports.default.exec(text)) !== null) {
    const token = exports.matchToToken(match);
    result.push([token.type, token.value]);
  }
  return result;
};
"""
    if task == "f2":
        tables = s[s.index("const specialMainSymbols"):s.index("export const mainSymbols")]
        fn = s[s.index("const replacements = "):].rstrip()
        fn = fn.replace("export const replaceSymbols", "const replaceSymbols")
        fn = fn.replace("useFallback = !shouldUseMain", "useFallback")
        return tables + "const fallbackSymbols = specialFallbackSymbols;\n" + fn + """

module.exports = ({text, fallback}) => replaceSymbols(text, {useFallback: fallback});
"""
    if task == "f3":
        notice = s[:s.index("/**\n * Module exports.")]
        body = s[s.index("var FIELD_NAME_REGEXP"):s.index("/**\n * Mark that a request")].rstrip()
        return notice + body + """

module.exports = ({existing, append: names}) => append(existing, names);
"""
    if task == "f4":
        notice = s[:s.index("var contentType = ")]
        body = s[s.index("function parseAcceptLanguage("):].rstrip()
        body = body.replace("var accepts = parseAccept(accept);",
                            "var accepts = accept.map(x => ({type: x.language, parameters: {q: String(x.quality / 100)}}));")
        body = body.replace("contentType.parse(language)", "{type: language, parameters: {}}")
        return notice + body + """

module.exports = preferences => preferredLanguages(preferences, ['en-US', 'fr', 'en', 'fr-CA']);
"""
    raise ValueError(task)


def pins():
    targets = {f"https://registry.npmjs.org/{n}/-/{n}-{v}.tgz": task
               for task, (n, v, *_) in SPECS.items()}
    result = {}
    for path in (CACHE / "index-v5").rglob("*"):
        if not path.is_file():
            continue
        for line in path.read_bytes().splitlines():
            if b".tgz" not in line or b"\t" not in line:
                continue
            entry = json.loads(line.split(b"\t", 1)[1])
            url = "https://" + entry.get("key", "").split("https://")[-1]
            task = targets.get(url)
            token = entry.get("integrity") or ""
            if task and token.startswith("sha512-") and token != result.setdefault(task, token):
                raise ValueError(f"Conflicting hashes for {task}")
    if result.keys() != SPECS.keys():
        raise ValueError("Incomplete local cache")
    return result


def fetch_local(task, integrity):
    name, version, repo, path, license_path, note = SPECS[task]
    digest = b64decode(integrity.removeprefix("sha512-"), validate=True).hex()
    blob = (CACHE / "content-v2/sha512" / digest[:2] / digest[2:4] / digest[4:]).read_bytes()
    if sha512(blob).hexdigest() != digest:
        raise ValueError(task + " cache digest")
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
        def member(file):
            m = archive.getmember("package/" + file)
            if not m.isfile() or m.size > 250000:
                raise ValueError("Invalid archive member")
            return archive.extractfile(m).read()
        manifest = json.loads(member("package.json"))
        original, license_text = member(path), member(license_path)
    if (manifest["name"], manifest["version"], manifest["license"], manifest["repository"]) != (
            name, version, "MIT", repo) or b"Permission is hereby granted" not in license_text:
        raise ValueError(task + " manifest or license mismatch")
    source = adapt(task, original.decode("utf-8").replace("\r\n", "\n"))
    local = f"licenses/{task}.txt"
    data = dict(source=source, origin=f"{repo} · {name}@{version} · {path} · MIT ({local})。{note}")
    pin = dict(repo=repo, package=name, version=version, integrity=integrity, member=path,
               sha256=sha256(original).hexdigest(), reader_sha256=sha256(source.encode()).hexdigest(),
               license="MIT", license_member=license_path, notice_sha256=sha256(license_text).hexdigest(),
               local=local, changes=note)
    return data, pin, license_text
