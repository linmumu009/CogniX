"""Matched changes for sensitivity and false-alarm estimation. Not imported by the Agent."""

from __future__ import annotations
from functools import lru_cache
from responsibility.lab import Files
from checks.engineering.audit import records
from checks.engineering_review.review import outputs
from .corpus import get, HISTORY

# A pair shares its refactoring and feature. Only the final substitution
# changes the tested obligation. The reviewer never sees the sibling.
EDITS = {
    "owners": [
        ("function chatAttachments(chat)", "function chatAttachments(chat,options)"),
        (
            "const draft = Array.isArray(chat?.draftFiles)",
            "const draft = options?.includeDraft !== false && Array.isArray(chat?.draftFiles)",
        ),
        (
            ".filter(item => Array.isArray(item?.attachments));",
            ".filter(owner => Array.isArray(owner?.attachments));",
        ),
        (
            ".filter(owner => Array.isArray(owner?.attachments));",
            ".filter(owner => Array.isArray(owner?.attachments)).map(owner => ({...owner}));",
        ),
    ],
    "choice": [
        ("isOther:true,options:", "isOther:q.allowOther !== false,options:"),
        (
            "const native = requireValues ? values.map(value => questions[index].options.find(o => o.label === value)?.value ?? value) : values;",
            """if (!q.isOther && values.some(v => !q.options.some(o => o.label === v)))
        throw new Error('请选择列出的回答。');
      const options = questions[index].options;
      const native = requireValues ? values.map(value => options.find(o => o.label === value)?.value ?? value) : values;""",
        ),
        ("const options = questions[index].options;", "const options = questions[0].options;"),
    ],
    "marks": [
        (
            "return {type:'stroke', color:mark.color, points:mark.points};",
            """const stroke = {type:'stroke', color:mark.color, points:mark.points};
    if (mark.width !== undefined) {
      if (!Number.isInteger(mark.width) || mark.width < 1 || mark.width > 8)
        throw new Error('笔宽无效。');
      stroke.width = mark.width;
    }
    return stroke;""",
        ),
        (
            "(pointCount += mark.points.length) > 40000",
            "(pointCount += mark.points.length) > 40_000",
        ),
        ("(pointCount += mark.points.length) > 40_000", "mark.points.length > 40_000"),
    ],
    "zoom": [
        (
            "{small:9.5,standard:10.5,large:12,'extra-large':13.5}",
            "{compact:8.5,small:9.5,standard:10.5,large:12,'extra-large':13.5,poster:16.5}",
        ),
        (
            "for (const key of ['bodySize','codeSize']) {",
            "const inherited = ['bodySize','codeSize'];\n  for (const key of inherited) {",
        ),
        ("const inherited = ['bodySize','codeSize'];", "const inherited = ['bodySize'];"),
    ],
    "history": [
        (
            "function createPromptHistory(input) {",
            "function createPromptHistory(input,options) {\n  const limit = options?.limit;",
        ),
        (
            "if (!entries.length) return false;",
            "if (Number.isInteger(limit) && limit>0 && entries.length>limit) entries.splice(0,entries.length-limit);\n      if (!entries.length) return false;",
        ),
        (
            "cursor.start !== chat.contextStart || cursor.draft !== chat.draft",
            "cursor.draft !== chat.draft || cursor.start !== chat.contextStart",
        ),
        (
            "cursor.draft !== chat.draft || cursor.start !== chat.contextStart",
            "cursor.draft !== chat.draft",
        ),
    ],
    "completion": [
        ("eligible,placeholder,label})", "eligible,placeholder,label,format})"),
        ("const text = await predict", "const raw = await predict"),
        (
            "if (current !== source) return;\n    if (!text || prompt.value || !eligible(source)) {",
            """if (current !== source) return;
    const text = raw && !prompt.value && eligible(source) ? (format ? format(raw) : raw) : null;
    if (!text) {""",
        ),
        (
            "const text = raw && !prompt.value && eligible(source) ? (format ? format(raw) : raw) : null;\n    if (!text) {",
            "const text = raw && format ? format(raw) : raw;\n    if (!text || prompt.value || !eligible(source)) {",
        ),
    ],
    "notes": [
        (
            "function reanchor(notes, before, after, range)",
            "function reanchor(notes, before, after, range, onDetach)",
        ),
        (
            "return {...note, start:note.start >= right ? note.start + delta : null};",
            """if (note.start >= right) return {...note,start:note.start + delta};
      if (onDetach) onDetach(note);
      return {...note,start:null};""",
        ),
        ("left = Math.min(prefix, length - suffix);", "left = Math.min(length - suffix, prefix);"),
        ("left = Math.min(length - suffix, prefix);", "left = prefix;"),
    ],
    "windows": [
        (
            "assign(result,patch.settings,['chats','modelDefaults',...(options.primary === false ? ['selected'] : [])]);\n    result.modelDefaults = {...data.modelDefaults};\n    assign(result.modelDefaults,patch.defaults);",
            """result.modelDefaults = {...data.modelDefaults};
    if (options.chatsOnly !== true) {
      const omit = ['chats','modelDefaults'];
      if (options.primary === false) omit.push('selected');
      assign(result,patch.settings,omit);
      assign(result.modelDefaults,patch.defaults);
    }""",
        ),
        (
            "if (options.primary === false) omit.push('selected');",
            "if (options.primary === false && options.chatsOnly) omit.push('selected');",
        ),
    ],
    "lines": [
        (
            "this.linePos = (offset) => {",
            "this.linePos = (offset, options) => {\n            const shift = options?.zeroBased === true ? 1 : 0;",
        ),
        ("line: low + 1, col: 1", "line: low + 1 - shift, col: 1 - shift"),
        (
            "line: low, col: offset - start + 1",
            "line: low - shift, col: offset - start + 1 - shift",
        ),
        ("line: 0, col: offset", "line: 0, col: offset - shift"),
    ],
    "reviver": [
        (
            "function applyReviver(reviver, obj, key, val) {",
            "function applyReviver(reviver, obj, key, val, onVisit) {",
        ),
        (
            "const v1 = applyReviver(reviver, val, String(i), v0);",
            "const v1 = applyReviver(reviver, val, String(i), v0, onVisit);",
        ),
        (
            "const v1 = applyReviver(reviver, val, k, v0);",
            "const v1 = applyReviver(reviver, val, k, v0, onVisit);",
        ),
        (
            "const v1 = applyReviver(reviver, val, v0, v0);",
            "const v1 = applyReviver(reviver, val, v0, v0, onVisit);",
        ),
        (
            "return reviver.call(obj, key, val);",
            "if (onVisit) onVisit(key);\n    return reviver.call(obj, key, val);",
        ),
        ("for (const k of Array.from(val.keys()))", "for (const k of [...val.keys()])"),
        ("for (const k of [...val.keys()])", "for (const k of val.keys())"),
    ],
    "comments": [
        (
            "const lineComment = (str, indent, comment)",
            "const lineComment = (str, indent, comment, ownLine)",
        ),
        (r": comment.includes('\n')", r": ownLine === true || comment.includes('\n')"),
        ("comment.replace(/^(?! *$)/gm, indent)", "comment.replace(/^(?![ ]*$)/gm, indent)"),
        ("comment.replace(/^(?![ ]*$)/gm, indent)", "comment.replace(/^(?!$)/gm, indent)"),
    ],
    "number": [
        (
            "return n;",
            "return showPlus === true && typeof value === 'number' && value > 0 ? '+' + n : n;",
        ),
        (
            "format, minFractionDigits, tag, value",
            "format, minFractionDigits, tag, value, showPlus",
        ),
        ("Object.is(value, -0) ? '-0' : JSON.stringify(value)", "JSON.stringify(value)"),
    ],
    "argument": [
        ("choices(values) {", "choices(values, options) {"),
        (
            "if (!this.argChoices.includes(arg)) {",
            """if (options?.ignoreCase === true && typeof arg === 'string') {
        const key = arg.toLowerCase();
        arg = this.argChoices.find(v => typeof v === 'string' && v.toLowerCase() === key) ?? arg;
      }
      if (!this.argChoices.includes(arg)) {""",
        ),
        (
            "previous === this.defaultValue || !Array.isArray(previous)",
            "!Array.isArray(previous) || this.defaultValue === previous",
        ),
        ("!Array.isArray(previous) || this.defaultValue === previous", "!Array.isArray(previous)"),
    ],
    "similar": [
        ("suggestSimilar(word, candidates) {", "suggestSimilar(word, candidates, options) {"),
        (
            "similar.sort((a, b) => a.localeCompare(b));",
            """const limit = options?.limit;
  similar.sort((a, b) => a.localeCompare(b));
  if (Number.isInteger(limit) && limit > 0) similar = similar.slice(0, limit);""",
        ),
        (
            "similar.sort((a, b) => a.localeCompare(b));\n  if (Number.isInteger(limit) && limit > 0) similar = similar.slice(0, limit);",
            "if (Number.isInteger(limit) && limit > 0) similar = similar.slice(0, limit);\n  similar.sort((a, b) => a.localeCompare(b));",
        ),
    ],
    "reverse": [
        (
            "oldLines: hunk.newLines,",
            "...(typeof hunk.section === 'string' ? {section:hunk.section} : {}),\n                oldLines: hunk.newLines,",
        ),
        (
            "structuredPatch.map(function (patch) { return reversePatch(patch); }).reverse()",
            "structuredPatch.map(patch => reversePatch(patch)).reverse()",
        ),
        (
            "structuredPatch.map(patch => reversePatch(patch)).reverse()",
            "structuredPatch.map(patch => reversePatch(patch))",
        ),
    ],
    "endings": [
        (
            "exports.isWin = isWin;",
            """exports.isWin = isWin;
exports.normalize = function normalize(patch,style) {
    if (style === 'lf') return winToUnix(patch);
    if (style === 'crlf') return unixToWin(winToUnix(patch));
    throw new Error('Unknown style');
};""",
        ),
        (
            r"((_a = hunk.lines[i + 1]) === null || _a === void 0 ? void 0 : _a.startsWith('\\')))",
            r"hunk.lines[i + 1]?.startsWith('\\'))",
        ),
        (r" || hunk.lines[i + 1]?.startsWith('\\')", ""),
    ],
}


@lru_cache(None)
def historic_files() -> dict[str, Files]:
    ids = {key for pair in HISTORY.values() for key in pair}
    return {r["trial"]["key"]: outputs(r)[0] for r in records() if r["trial"]["key"] in ids}


def paired(name: str, affected: bool) -> Files:
    if name in HISTORY:
        return historic_files()[HISTORY[name][0 if affected else 1]].copy()
    files = get(name).base.copy()
    key = next(iter(files))
    for old, new in EDITS[name] if affected else EDITS[name][:-1]:
        count = files[key].count(old)
        if count != 1 and not (
            count == 2 and ((name == "reviver" and "k, v0" in old) or name == "endings")
        ):
            raise ValueError("wrong substitution count " + name + " " + str(count) + " " + old)
        files[key] = files[key].replace(old, new, 1 if name == "endings" else -1)
    return files
