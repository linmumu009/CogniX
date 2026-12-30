"""Independent, known working changes. Never used as suggestions or in task input."""

from __future__ import annotations

from engineering.runner import failures, run_tests
from .cases import tickets
from .origins import REPAIRS, TASKS, snapshot


def replace(s: str, a: str, b: str) -> str:
    if s.count(a) != 1:
        raise ValueError(a)
    return s.replace(a, b)


def change(s: str, start: str, end: str, text: str) -> str:
    i = s.index(start)
    return s[:i] + text + s[s.index(end, i + 1) :]


def witness(name: str, stage: int = 0) -> dict[str, str]:
    if name in REPAIRS:
        return snapshot(name, solved=True)
    files = snapshot(name)
    key = next(iter(files))
    x = files[key]
    q = files.get("quiz-model.js", "")
    if name == "pilot":
        x = replace(x, "points:mark.points", "points:mark.points.map(p=>p.slice())")
    elif name == "race":
        x = replace(
            x,
            "current = source;",
            "const token = current = {source,runId:source.runId,replyId:source.replyId};",
        )
        x = replace(x, "!eligible(current)", "!eligible(current.source)")
        x = replace(x, "current !== source", "current !== token")
        x = replace(x, "source.text = text;", "token.text = text;")
    elif name == "search":
        x = replace(
            x, "group.text !== message.text", "group.text !== message.text || group.query !== query"
        )
        x = replace(
            x,
            "group = indexMessage(message,query);",
            "group = {...indexMessage(message,query),query};",
        )
    elif name == "rounds":
        helper = """function checkedOrder(order,size) {
    if (!Array.isArray(order)||!order.length||new Set(order).size!==order.length||
        ![...order].every(v=>Number.isInteger(v)&&v>=0&&v<size)) throw Error('order');
    return [...order];
  }
  """
        x = replace(x, "function validateRound", helper + "function validateRound")

        def refactor(s: str, guard: str, call: str) -> str:
            i = s.index("function validateRound")
            return s[:i] + change(s[i:], "if (!Array.isArray(order)", guard, call + ";\n    if (")

        x = refactor(x, "!Array.isArray(results)", "checkedOrder(order,size)")
        x = replace(x, "return {format,", "return {checkedOrder,format,")
        q = refactor(q, "!Array.isArray(answers)", "cards.checkedOrder(order,questions.length)")
    elif name == "import":
        x = replace(
            x,
            "if (data?.version !== 1)",
            "if(data?.version===2)return deck("
            + ("readRows(text)" if stage else "data.rows")
            + ".map(r=>({front:r.q,back:r.a})));\n    if (data?.version !== 1)",
        )
        if stage:
            x = replace(
                x,
                "function decode(text)",
                """function readRows(text){
    const o=JSON.parse(text);
    if(o?.version!==2||!Array.isArray(o.rows)||!o.rows.length) throw Error('rows');
    return o.rows;
  }
  function decode(text)""",
            )
            x = replace(x, "return {format,", "return {readRows,format,")
            q = replace(
                q,
                "if (data?.version !== 1)",
                """if(data?.version===2) return deck(cards.readRows(text).map(r=>{
      if(!Number.isInteger(r.answer)) throw Error('answer');
      return {prompt:r.q,options:r.choices,correct:r.answer-1};
    }));
    if (data?.version !== 1)""",
            )
    elif name == "merge":
        x = replace(
            x,
            "fields(before,after,['chats','modelDefaults'])",
            "fields(before,after,['chats','modelDefaults','colorOverrides'])",
        )
        x = replace(
            x,
            "return edits.length || settings || defaults ? {edits,settings,defaults}",
            """const colors=fields(before.colorOverrides||{},after.colorOverrides||{});
    return edits.length || settings || colors || defaults ? {edits,settings,defaults,colors}""",
        )
        x = replace(
            x,
            "assign(result.modelDefaults,patch.defaults);",
            """assign(result.modelDefaults,patch.defaults);
    if(patch.colors){
      result.colorOverrides={...data.colorOverrides};
      assign(result.colorOverrides,patch.colors);
    }""",
        )
        if stage:
            x = replace(
                x,
                "fields(prev,row,chats ? ['id','messages']",
                "fields(prev,row,chats ? ['id','messages','viewPrefs']",
            )
            x = replace(
                x,
                "if (!change && !messages.length)",
                "const prefs=chats?fields(prev.viewPrefs||{},row.viewPrefs||{}):null;\n      if (!prefs&&!change && !messages.length)",
            )
            x = replace(
                x,
                "const edit = {id:row.id,change,messages};",
                "const edit = {id:row.id,change,messages,prefs};",
            )
            x = replace(
                x,
                "next.messages = applyRecords",
                "if(edit.prefs){next.viewPrefs={...row.viewPrefs};assign(next.viewPrefs,edit.prefs);}\n        next.messages = applyRecords",
            )
    elif name == "anchors":
        condition = (
            "note.trackMoves===true && before.slice(note.start,note.start+note.quote.length)===note.quote && "
            if stage
            else ""
        )
        x = replace(
            x,
            "return {...note, start:",
            """if(note.start<right && """
            + condition
            + """note.quote){
        const n=after.indexOf(note.quote);
        if(n>=0 && n===after.lastIndexOf(note.quote))return {...note,start:n};
      }
      return {...note, start:""",
        )
    elif name == "recall":
        x = replace(x, "const entries = messages()", "let entries = messages()")
        x = replace(
            x,
            "if (!entries.length)",
            """entries=entries.filter((v,i)=>i===0||entries[i-1]!==v);
      if(Number.isInteger(options?.limit)&&options.limit>0)entries=entries.slice(-options.limit);
      if (!entries.length)"""
            if stage
            else "entries=Array.from(new Set(entries.reverse())).reverse();\n      if (!entries.length)",
        )
        if stage:
            x = replace(
                x,
                "function createPromptHistory(input)",
                "function createPromptHistory(input,options)",
            )
    elif name == "quiz":
        q = replace(
            q,
            "const expected = back.slice(0,maxOption);",
            """let expected='';
      for(const ch of back){if(expected.length+ch.length>maxOption)break;expected+=ch;}""",
        )
    else:
        raise ValueError(name)
    files[key] = x
    if q:
        files["quiz-model.js"] = q
    return files


def validate() -> dict[str, int]:
    stages = held = visible = 0
    for name in TASKS:
        source = snapshot(name)
        for i, task in enumerate(tickets(name)):
            tests = {**task.exposed(), **task.private}
            before = failures(run_tests(source, task.exposed()))
            source = witness(name, i)
            after = failures(run_tests(source, tests))
            if not before or after:
                raise ValueError((name, i, before, after))
            if name != "pilot":
                stages += 1
                visible += len(task.exposed())
                held += len(task.private)
    return {"stages": stages, "visible": visible, "hidden": held}


if __name__ == "__main__":
    print(validate())
