"""Open the actual offline document and exercise the action choices in Chromium."""
from __future__ import annotations
import argparse
from playwright.sync_api import sync_playwright
from checks.engineering.ledger import check
from .reader import OUTPUT


def smoke(preview=False):
    base = OUTPUT.parent / "runs" / "eleven-reader"
    if preview:
        base.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-background-networking", "--disable-extensions"],
        )
        try:
            for w, h in ((1440, 980), (390, 844), (768, 1024), (320, 710)):
                ctx = browser.new_context(
                    offline=True,
                    service_workers="block",
                    permissions=[],
                    viewport=dict(width=w, height=h),
                )
                ctx.route(
                    "**/*",
                    lambda r: r.continue_() if r.request.url == OUTPUT.as_uri() else r.abort(),
                )
                page = ctx.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on("console", lambda e: errors.append(e.text) if e.type == "error" else None)
                page.goto(OUTPUT.as_uri())
                page.set_default_timeout(3500)

                def capture(where):
                    if preview:
                        page.screenshot(path=str(base / f"{where}-{w}.png"))
                    check(not errors, "browser error " + repr(errors))
                    check(
                        page.evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),
                        f"{w} {where} overflow",
                    )

                def click(css):
                    page.locator(css).first.click()

                check(page.locator("#chart button").count() == 5, "missing chart")
                check(page.locator("#topic option").count() == 12, "missing topics")
                capture("top")
                click('[data-chart="decision"]')
                check("首选从 候选 1 改为 候选 2" in page.locator("#stage").inner_text(), "wrong retraction")
                capture("step")
                click('[data-action="toggle"]')
                check("两次都返回" not in page.locator("#stage").inner_text(), "premature observation")
                click('[data-action="toggle"]')
                click('[data-view="play"]')
                click('[data-offer="2"]')
                check(page.locator("#stage .answer").count() == 4, "no forecast")
                click('[data-action="ask"]')
                check(page.locator('[data-offer="2"]').is_disabled(), "repeated question")
                check("排除候选 1、3" in page.locator("#stage").inner_text(), "simulated result")
                click('[data-offer="11"]')
                page.evaluate('document.querySelector("#lab").scrollIntoView()')
                capture("play")
                click('[data-action="ask"]')
                click('[data-action="end"]')
                check("候选 2 通过全部" in page.locator("#under").inner_text(), "wrong simulated score")
                click('[data-demo="csv"]')
                click(".steps button:last-child")
                check("仍有 8 项错误" in page.locator("#under").inner_text(), "missed CSV failure")
                click("#under details:last-child summary")
                check(page.locator("#under .grid tbody tr").count() == 31, "missing grade rows")
                capture("failure")
                page.locator("#budget").focus()
                page.keyboard.press("Home")
                check(page.locator("#shown").inner_text() == "0 点", "no slider")
                check(
                    page.locator("#costTable tbody tr:nth-child(3) td:nth-child(2)").inner_text()
                    == "10",
                    "budget 0",
                )
                page.keyboard.press("End")
                check(page.locator("#shown").inner_text() == "6 点", "budget end")
                page.evaluate('document.querySelector("#limits").scrollIntoView()')
                capture("after")
                page.locator("#setting").select_option("00")
                check("不用提问" in page.locator("#observation").inner_text(), "unnecessary question")
                page.locator("#setting").select_option("11")
                page.locator("#block").select_option("0")
                check("wωι" in page.locator("#observation").inner_text(), "wrong witness")
                page.evaluate('document.querySelector(".witness").scrollIntoView()')
                capture("witness")
                witness_counts = page.evaluate(
                    """() => {
                  let asked=0, all=0, changes=0;
                  for(const k of ["00","11","01","10"]){
                    for(let i=0;i<16;i++){
                      $("setting").value=k;
                      $("block").value=i;
                      independent();
                      const summary=$("observation").innerText;
                      if(document.documentElement.scrollWidth>innerWidth+1 || !summary.includes("815"))throw Error("missing grade");
                      if(summary.includes("用一点问"))asked++;
                      if(summary.includes("换用其他"))changes++;
                      if(summary.includes("四份原始模型代码都给出"))all++;
                    }
                  }
                  return [asked,changes,all];
                }"""
                )
                check(
                    witness_counts == [32, 32, 30],
                    "wrong witness summaries " + repr(witness_counts),
                )
                counts = page.evaluate(
                    """() => {
                  let visits=0, checks=0;
                  for(let i=0;i<data.topics.length;i++){
                    for(let m=0;m<2;m++){
                      for(const a of arms){
                        topic=i;mode=m;manual=false;arm=a;reset();
                        const path=track();
                        const test=()=>{
                          if(document.documentElement.scrollWidth>innerWidth+1)
                            throw Error('overflow '+[i,m,a,step]);
                        };
                        for(let j=0;j<=path.steps.length;j++){
                          step=j;present();test();
                          if(j<path.steps.length){
                            if(document.querySelectorAll('#stage .removed').length!==path.steps[j].removed.length)
                              throw Error('bad withdrawals');
                            checks++;
                          }else{
                            if(document.querySelectorAll('#under .grid tbody tr').length!==31)throw Error('wrong terminal');
                            visits++;
                          }
                        }
                        manual=true;reset();
                        for(const s of path.steps){
                          own.selected=s.plan.index;ask();
                          if(JSON.stringify(own.live)!==JSON.stringify(s.after))throw Error('different selection');
                        }
                        if(own.live[0]!==path.choice||3-own.left!==path.cost)throw Error('incorrect simulated route');
                      }
                    }
                  }
                  return [visits,checks];
                }"""
                )
                check(counts == [120, 251] and not errors, "unmatched viewer " + repr(errors))
                print(w, h, counts, browser.version, flush=True)
                ctx.close()
        finally:
            browser.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--preview", action="store_true")
    smoke(p.parse_args().preview)
