"""Offline desktop and mobile usability checks. No browser profile, server or remote assets."""

from __future__ import annotations
import argparse
from pathlib import Path
from checks.engineering.ledger import check
from checks.lineage.ledger import HOME
from .publish import PAGE


def verify(file: Path, shots: Path | None = None):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-extensions", "--disable-background-networking"],
        )
        try:
            ctx = browser.new_context(offline=True, permissions=[], service_workers="block")
            page = ctx.new_page()
            page.set_default_timeout(3500)
            errors = []
            urls = []
            page.on("pageerror", lambda e: errors.append(str(e)[:180]))
            page.on("console", lambda m: errors.append(m.text[:180]) if m.type == "error" else None)
            page.on(
                "request",
                lambda r: urls.append(r.method) if not r.url.startswith("file:") else None,
            )

            def verify_page():
                check(
                    not errors and not urls, "script error or network activity " + str(errors[:3])
                )
                check(
                    page.evaluate("document.documentElement.scrollWidth <= innerWidth+1"),
                    "page overflow",
                )
                text = " ".join(
                    page.locator(
                        "#view .bar, #view .rail strong, #view .signal strong"
                    ).all_inner_texts()
                )
                check("NaN" not in text and "[object Object]" not in text, "unrendered value")
                check(page.locator("nav [aria-current=page]").count() == 1, "ambiguous selection")

            def shot(name):
                verify_page()
                if shots:
                    page.evaluate("scrollTo(0,0)")
                    shots.mkdir(parents=True, exist_ok=True)
                    page.screenshot(path=str(shots / (name + str(width) + ".png")))

            def click(name):
                page.locator('nav [data-tab="' + name + '"]').click()
                verify_page()

            for width in (1280, 390):
                page.set_viewport_size({"width": width, "height": 932})
                page.goto(file.as_uri())
                shot("history")
                check(page.locator(".hero .bar").count() == 5, "missing mechanisms")
                for label in ("上游配对", "现场初稿"):
                    page.locator("#groups").get_by_role("button", name=label).click()
                    for level in ("upstream", "behavior", "full"):
                        page.get_by_label("评分", exact=True).select_option(level)
                        verify_page()
                        correct = page.evaluate(
                            """()=>{const p=document.querySelector('#groups [aria-pressed=true]').textContent;
                        const g=info.report.panels[p==='上游配对'?'historical':'fresh'];
                        if(g.n===0)return document.querySelectorAll('.bar').length===0;
                        const level=document.querySelector('#filters select').value;
                        const totals=g[level].totals;
                        return [...document.querySelectorAll('.bar strong')].every((x,i)=>
                        x.textContent===totals[methods[i]].clean+' / '+g.n)}"""
                        )
                        check(correct, "chart and summary disagree")
                shot("generated")
                page.locator(".outcomes button").first.click()
                verify_page()
                options = (
                    page.get_by_label("记录", exact=True)
                    .locator("option")
                    .evaluate_all("options=>options.map(x=>x.value)")
                )
                check(len(options) == len(set(options)) == 24, "lost starting point")
                for k in options:
                    page.get_by_label("记录", exact=True).select_option(k)
                    check(page.url.endswith("#" + k), "broken link")
                    verify_page()
                    if file == PAGE and k in (
                        "h001",
                        "h005",
                        "h006",
                        "h009",
                        "h015",
                        "h018",
                        "h021",
                    ):
                        page.locator(".diagnosis summary").click()
                        check(page.locator(".diagnosis pre").is_visible(), "diagnostic hidden")
                        verify_page()
                    if page.locator(".trial-tabs").count():
                        for text in ("修复轨迹", "上游测试", "逐次用量", "实验证据"):
                            page.locator(".trial-tabs").get_by_text(text, exact=True).click()
                            verify_page()
                page.get_by_label("记录", exact=True).select_option("h001")
                shot("case")
                page.locator("summary").first.click()
                verify_page()
                click("gate")
                shot("gate")
                for x in page.get_by_label("样本", exact=True).locator("option").all():
                    page.get_by_label("样本", exact=True).select_option(x.get_attribute("value"))
                    for k in ("miss", "false", "stop", "all"):
                        page.get_by_label("查看", exact=True).select_option(k)
                        verify_page()
                    for src in ("external_only", "reading", "any"):
                        page.get_by_label("来源", exact=True).select_option(src)
                        verify_page()
                    if page.get_by_label("来源", exact=True).locator("option[value=short]").count():
                        page.get_by_label("来源", exact=True).select_option("short")
                        verify_page()
                        page.get_by_label("来源", exact=True).select_option("any")
                click("prior")
                page.get_by_label("样本", exact=True).select_option("g:paired")
                page.get_by_label("记录", exact=True).select_option("truncated")
                shot("memory")
                check("g127" in page.locator("#view").inner_text(), "missing chronological record")
                for x in page.get_by_label("样本", exact=True).locator("option").all():
                    page.get_by_label("样本", exact=True).select_option(x.get_attribute("value"))
                    for selection in ("red", "all", "truncated"):
                        page.get_by_label("记录", exact=True).select_option(selection)
                        verify_page()
                click("price")
                shot("cost")
                for name in ("上游配对", "现场初稿"):
                    page.locator("#groups").get_by_role("button", name=name).click()
                    verify_page()
                page.goto(file.as_uri() + "#h002")
                check("输出配置继承" in page.locator("#view").inner_text(), "deep link ignored")
                verify_page()
            print(
                "Chrome",
                browser.version,
                "desktop and mobile",
                len(errors),
                "errors",
                len(urls),
                "remote requests",
            )
        finally:
            browser.close()


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--preview", action="store_true")
    cli.add_argument("--shots", action="store_true")
    a = cli.parse_args()
    folder = HOME / "runs" / ("green-illustration" if a.preview else "history-shots")
    verify(folder / "sample.html" if a.preview else PAGE, folder if a.shots else None)
