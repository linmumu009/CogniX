"""Repository compatibility is a separate outcome and never changes the frozen score."""

from __future__ import annotations

from functools import lru_cache
from checks.engineering.design import FAMILY, scopes
from checks.engineering.origins import snapshot
from checks.engineering.witness import witness
from engineering.runner import run_tests
from .source import HERE, sources

FULL = {
    "race": ("keyboard", "input_method"),
    "search": ("literal", "versions", "project_filter", "topic", "sparse"),
    "queue": ("reopen", "followup"),
    "rounds": ("suggestions",),
    "import": ("suggestions",),
    "merge": ("projection",),
    "anchors": ("positions",),
    "recall": ("old_repeats", "draft_scopes"),
    "docs": ("projection",),
    "quiz": ("suggestions",),
}
PARTS = {
    **{
        name: ("quiz_choices", "cards_message", "quiz_message")
        for name in ("rounds", "import", "quiz")
    },
    "notice": ("event_label",),
    "step": ("delivery",),
    "docs": ("committed_files",),
    "merge": ("committed_files",),
}
# New product requirements explicitly replace old repeated-prompt behaviour.
# Keep, label and count this old assertion. It never vetoes a new requirement.
OBSOLETE = {"old_repeats"}


@lru_cache(None)
def shim() -> str:
    return (HERE / "adapter.cjs").read_text("utf8") + "\n"


def prepare(name: str, files: dict[str, str]) -> tuple[dict[str, str], dict[str, str]]:
    src = sources()
    bundle = files.copy()
    header = ""
    if name == "race":
        header = (
            "const {createComposerPrediction}=load('composer-prediction.js');\n" + src["composer"]
        )
    if name == "recall":
        bundle.update({"conversation.js": src["conversation"], "conversation-turn.js": src["turn"]})
        header = (
            """const {createPromptHistory}=load('composer-history.js');
        const {conversationPath}=load('conversation.js');\n"""
            + src["history_setup"]
        )
    if name == "search":
        bundle["conversation-turn.js"] = src["turn"]
        bundle["search-stack.js"] = "\n".join(
            [src["turn"], src["conversation"], files["chat-search.js"]]
        )
        header = (
            "const {localIndex,locate,resultNumber,occurrences,globalHits}=load('search-stack.js');"
        )
    if name == "queue":
        bundle["conversation.js"] = src["queue_helpers"]
        header = (
            """const Turn=load('conversation-turn.js');
        const {restoreConversation}=load('conversation.js');\n"""
            + src["turn_setup"]
        )
    if name in ("docs", "merge"):
        bundle["vault-state.js"] = src["projection_helper"]
        header = """const {projection}=load('vault-state.js');
        const {diff,acknowledgedDraftImages,asReferences,rebase}=load('conversation-sync.js');"""
    if name in ("quiz", "rounds", "import"):
        # Route only the two literal imports from the desktop study adapter.
        bundle["study.cjs"] = src["study"].replace("../renderer/", "./")
        header = """const cards=load('flashcards-model.js'),quiz=load('quiz-model.js');
        const {studyFormat}=load('study.cjs');
        const saved={id:1,revision:1};
        const store={updateStudy(kind,id,revision,round){
          return studyFormat(kind).round(round,kind==='quiz'?[{options:['X','Y']},{options:['X','Y','Z']}]:[1,2]);
        }};"""
    wrappers = {
        "event_label": """
            const events=[];
            const emit=load('protocol-lines.cjs').unknownProtocolMessages(e=>events.push(e),'stepcode-rpc');
            emit('future_step_event');emit('future_step_event');
        """,
        "delivery": """
            const {StepInputs}=load('step-inputs.cjs');
            const image={kind:'image',dataUrl:'data:,a'};
            const file={loadImage:async()=>image};
            const reply={};
            const shared={
              leases:new Map([['step',{}]]),read:async()=>({chats:[{messages:[reply]}]}),
              async queue(op){
                if(op.action==='remove'){delete reply.queuedFollowup;return;}
                return reply.queuedFollowup={id:'item',text:op.text,attachments:[{imageHash:'blob'}]};
              }
            };
        """,
        "committed_files": """
            globalThis.atob=x=>x;
            globalThis.crypto={subtle:{digest:async(alg,x)=>x}};
            const meta={kind:'image',projectContext:{key:'material:1'}};
            const sent={chats:[{id:'b',messages:[],draft:'第一版',draftFiles:[{...meta,dataUrl:'data:,a'}]}],modelDefaults:{}};
            const saved=[{...meta,imageHash:'61'}];
            const draft=sent.chats[0],disk=structuredClone(sent);
            disk.chats[0].draftFiles=saved;
            function change(before,fn){const next=structuredClone(before);fn(next);return diff(before,next);}
        """,
    }
    tests = {}
    start = shim() + header + "\n"
    for case in FULL.get(name, ()):
        tests[case] = start + src[case] + "\nawait body();return true;"
    for case in PARTS.get(name, ()):
        tests[case] = start + wrappers.get(case, "") + "\n" + src[case] + "\nreturn true;"
    if not tests:
        raise ValueError("uncovered task")
    return bundle, tests


def probe(name: str, files: dict[str, str]) -> dict[str, str]:
    bundle, tests = prepare(name, files)
    return run_tests(bundle, tests)


def calibrate() -> dict[str, dict[str, str]]:
    out = {}
    for name in FAMILY:
        out[name + "-base"] = probe(name, snapshot(name))
        for i in range(len(scopes(name))):
            out[f"{name}-{i+1}"] = probe(name, witness(name, i))
    return out


if __name__ == "__main__":
    for key, r in calibrate().items():
        print(key, len(r), [k for k, v in r.items() if v != "pass"])
