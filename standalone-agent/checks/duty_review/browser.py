"""Check all slices, all per-start paths, real controls and small screens without networking."""
from __future__ import annotations
import argparse
from pathlib import Path
from checks.engineering.ledger import check
from . import view


def verify(html, preview=None):
    from playwright.sync_api import sync_playwright

    errors = []
    with sync_playwright() as p:
        chrome = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-background-networking", "--disable-extensions"],
        )
        try:
            ctx = chrome.new_context(
                offline=True,
                service_workers="block",
                permissions=[],
                viewport={"width": 1360, "height": 940},
                reduced_motion="reduce",
            )
            ctx.route("**/*", lambda r: r.abort())
            page = ctx.new_page()
            page.set_default_timeout(3500)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("request", lambda x: errors.append(x.url[:30]))
            page.on("console", lambda x: errors.append(x.text[:90]) if x.type == "error" else None)
            page.set_content(html)
            if preview:
                preview.mkdir(parents=True, exist_ok=True)

            def capture(name):
                if preview:
                    page.screenshot(path=preview / (name + ".png"), full_page=True)
                check(
                    page.evaluate("document.documentElement.scrollWidth<=innerWidth"),
                    "horizontal overflow on " + name,
                )

            capture("desktop")
            check(page.locator("[data-policy]").count() == 13, "missing primary policy")
            page.locator("[data-shortcut=d048]").click()
            check(
                "不合格放行" in page.locator("#facts").inner_text()
                and "上游回归失败" in page.locator("#facts").inner_text()
                and "原网格 24 项，0 项违约" in page.locator("#facts").inner_text()
                and page.input_value("#sample") == "d048",
                "wrong failure shortcut",
            )
            capture("leak")
            page.select_option("#sample", "d030")
            check("NaN" in page.locator("#facts").text_content(), "float value missing")
            page.locator("[data-policy=repeat]").click()
            check("可重复差异" in page.locator("#facts").inner_text(), "wrong active policy")
            page.locator("[data-panel=fresh]").click()
            page.select_option("#sample", index=0)
            capture("fresh")
            page.locator("[data-tab=roles]").click()
            page.locator("[data-policy=ask2]").click()
            page.select_option("#repeat", "bytes")
            check(page.evaluate("scope===10"), "wrong role lookup")
            page.locator("#notes").uncheck()
            page.locator("#bom").uncheck()
            check(page.evaluate("scope===1"), "failed binary inputs")
            page.select_option("#repeat", "quiet")
            capture("scope")
            page.locator("[data-tab=actual]").click()
            page.locator("[data-panel=extension]").click()
            capture("extension")
            page.set_viewport_size({"width": 375, "height": 815})
            for k in ("actual", "roles", "main"):
                page.locator("[data-tab=" + k + "]").click()
                capture("mobile-" + k)
            page.locator("[data-panel=paired]").click()
            page.locator("[data-policy=local_guided]").click()
            page.locator("#facts details").first.locator("summary").click()
            capture("mobile-open")
            result = page.evaluate(
                """()=>{
                let panels=0,cases=0,total=0;
                for(mode of ['main','actual','roles']){
                  for(const group of mode==='main'?['paired','fresh']:mode==='actual'?['restart','extension']:['roles']){
                    if(mode!=='roles')context[mode]=group;
                    render();
                    ++panels;
                    for(const k of Object.keys(caps[mode])){
                      action[mode]=k;
                      metrics();comparisons();
                      const z=scores()[k];
                      if(z.good+errors(z)+z.hold!==z.n)throw Error('totals');
                      if(!$('metrics').innerText.includes(f(z.good)+' / '+f(z.n)))throw Error('stale metrics');
                      for(const item of entries()){
                        selected[sourceKey()]=item.id;
                        ++cases;
                        for(scope=0;scope<(mode==='roles'?12:1);scope++){
                           facts();
                           const copied=$('facts').cloneNode(true);
                           // d030 legitimately contains a YAML NaN string in the experiment.
                           copied.querySelectorAll('pre').forEach(p=>p.remove());
                           const text=copied.textContent;
                           if(text.includes('undefined 笔')||text.includes('NaN')||
                             !text.includes(item.excluded?'未进入对比':niceName(k)))throw Error(item.id+' '+k);
                           ++total;
                        }
                        scope=11;
                      }
                    }
                  }
                }
                return {panels,cases,total};
            }"""
            )
            check(not errors, "browser errors " + str(errors[:2]))
            print("viewer", chrome.version, result, "errors", len(errors))
        finally:
            chrome.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true")
    a = parser.parse_args()
    verify(view.HTML.read_text("utf8"), Path("runs/duty-display") if a.preview else None)
