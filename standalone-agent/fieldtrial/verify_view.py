"""Optional Chromium smoke test for the self-contained file. Never contacts the provider."""
from __future__ import annotations

from collections import Counter

from .contract import ARMS, check
from .view import PAGE, attach, payload


def verify_counters(page, rows, part):
    check(page.locator("#counter").is_visible() == (part == "b"), "counterfactual scope")
    if part != "b":
        return
    for i in (1, 0):
        page.select_option("#evidence", value=str(i))
        expected = []
        for policy in (0, 1):
            for case in ("bad", "ok"):
                candidates = [
                    r
                    for r in rows
                    if r["delivery_task"] and r["op"] == "submit" and r["result"] == case
                ]
                hits = sum(bool(r["disagreement"][i][policy]) for r in candidates)
                expected.append(f"{hits} / {len(candidates)}" if candidates else "—")
        actual = page.locator("#gate td.num").all_text_contents()
        check(actual == expected, "counterfactual values")
        check(
            page.evaluate("document.documentElement.scrollWidth<=window.innerWidth"),
            "table overflow",
        )


def verify(data, html, snapshots=None):
    from playwright.sync_api import sync_playwright

    errors = []
    checks = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-background-networking", "--disable-extensions"],
        )
        try:
            ctx = browser.new_context(offline=True, service_workers="block", permissions=[])
            ctx.route("**/*", lambda route: route.abort())
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("request", lambda req: errors.append("unexpected network request"))
            page.set_default_timeout(3500)
            page.set_content(html)
            for width in (320, 390, 680, 875, 1320):
                page.set_viewport_size(dict(width=width, height=850))
                page.emulate_media(color_scheme="dark" if width in (390, 875) else "light")
                for part in "ab":
                    page.locator(f'[data-part="{part}"]').click()
                    for m in (-1, 0, 1):
                        for rep in (0, 1, 2):
                            page.select_option("#model", value=str(m))
                            page.select_option("#round", value=str(rep))
                            rows = [
                                r
                                for r in data["rows"]
                                if r["task"][0] == part
                                and (m == -1 or m == r["mid"])
                                and (not rep or r["rep"] == rep)
                            ]
                            facts = page.evaluate(
                                """() => ({
                               width: document.documentElement.scrollWidth,
                               ids: [...document.querySelectorAll('.tile')].map(b=>b.dataset.uid),
                               selected: document.querySelectorAll('.tile[aria-current=true]').length,
                               values: [...document.querySelectorAll('.summary:not(.arms)')].map(row=>
                                   [...row.querySelectorAll('.num')].slice(0,2).map(el=>
                                      Number(el.textContent.replace(/[,≥]/g,'')))),
                               invalid: /NaN|undefined/.test(document.body.innerText),
                               overflow: [...document.querySelectorAll('.panel, .answers, .task, .num, .ghead, .tile, #detail')].
                                    filter(el=>el.scrollWidth>el.clientWidth+2).map(x=>x.className)
                            })"""
                            )
                            check(
                                facts["width"] <= width and not facts["overflow"],
                                f"width {width} {part} {facts['overflow']}",
                            )
                            check(
                                Counter(facts["ids"]) == Counter(r["uid"] for r in rows)
                                and facts["selected"] == 1
                                and not facts["invalid"],
                                "visible paths",
                            )
                            values = [
                                [
                                    sum(r[k] for r in rows if r["arm"] == arm)
                                    for k in ("calls", "tokens")
                                ]
                                for arm in ARMS[part]
                            ]
                            check(values == facts["values"], "displayed totals")
                            verify_counters(page, rows, part)
                            last = page.locator(".tile").last
                            last.click()
                            uid = last.get_attribute("data-uid")
                            check(
                                uid in page.locator("#detail").inner_text()
                                and last.get_attribute("aria-current") == "true",
                                "selected outcome",
                            )
                            if snapshots and m == -1 and rep == 0 and width in (390, 1320):
                                page.evaluate("window.scrollTo(0,0)")
                                page.screenshot(
                                    path=str(snapshots / f"{part}{width}.png"), full_page=True
                                )
                            checks += 1
            check(not errors, ";".join(errors))
            print("Chrome", browser.version, "filter states", checks, "errors", len(errors))
        finally:
            browser.close()


if __name__ == "__main__":
    data = payload()
    html = PAGE.read_text("utf-8")
    check(attach(html, data) == html, "embedded result mismatch")
    verify(data, html)
