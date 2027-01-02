"""Optional end-to-end test of the offline report. No model, server or remote resources."""
from playwright.sync_api import sync_playwright
from .design import HERE, BATCH, check
from discovery.record import load


def main():
    rows = load(BATCH / "analysis.json")["rows"]
    errors = []
    with sync_playwright() as p:
        chrome = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-background-networking", "--disable-extensions"],
        )
        try:
            ctx = chrome.new_context(offline=True)
            page = ctx.new_page()
            page.set_default_timeout(5000)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "request",
                lambda req: errors.append(req.url) if not req.url.startswith("file:") else None,
            )
            page.goto((HERE / "RESULTS.html").as_uri())
            n = 0
            npoints = 0

            def fits():
                check(
                    page.evaluate("document.documentElement.scrollWidth<=innerWidth"),
                    "layout overflow",
                )
                check(not errors, "unexpected network or script error")

            for width in (320, 390, 736, 1100, 1440):
                page.set_viewport_size(dict(width=width, height=900))
                page.emulate_media(color_scheme="dark" if width in (320, 1100) else "light")
                for panel in "ahb":
                    page.locator("button[data-panel=" + panel + "]").click()
                    page.locator("#model").select_option("all")
                    page.locator("#round").select_option("all")
                    subset = [r for r in rows if r["panel"] == panel]
                    subjects = {r["group"] for r in subset}
                    check(
                        page.locator("#example option").count() == len(subjects), "missing groups"
                    )
                    if width == 1100:
                        for uid in sorted(subjects):
                            page.locator("#example").select_option(uid)
                            actual = page.locator("article .kicker").all_text_contents()
                            wanted = [r["id"][:9] for r in subset if r["group"] == uid]
                            check(sorted(actual) == sorted(wanted), "missing trajectory")
                            n += len(actual)
                            npoints += page.locator("article .point").count()
                            if "60653590d" in actual:
                                example = page.locator("article").nth(actual.index("60653590d"))
                                check(
                                    example.locator(".point").all_text_contents()
                                    == [
                                        "对照 typesetter · 保持相符",
                                        "对照 typesetter · 已修正",
                                        "对照 typesetter · 仍有冲突",
                                    ],
                                    "partial repair display",
                                )
                    page.locator("article summary").evaluate_all(
                        "(nodes)=>nodes.forEach(x=>x.click())"
                    )
                    fits()
                    for model, rep in [("D", "2"), ("Q", "1")]:
                        page.locator("#model").select_option(model)
                        page.locator("#round").select_option(rep)
                        sub = [r for r in subset if r["model"] == model and str(r["rep"]) == rep]
                        check(
                            page.locator("#example option").count()
                            == len({r["group"] for r in sub}),
                            "filter mismatch",
                        )
                        check(
                            page.locator(".comp:not(.hd)").count() == len({r["arm"] for r in sub}),
                            "missing series",
                        )
                        fits()
            for marker in (
                "60653590d",
                "0f1bfa2b6",
                "2620d7df7",
                "54923c48c",
                "1b9ca5ee5",
                "8662a782c",
                "25ed9b0de",
            ):
                page.goto((HERE / "RESULTS.html").as_uri() + "#" + marker)
                page.locator(f'article[id="{marker}"][data-selected]').wait_for(state="visible")
                check(
                    page.locator("article[data-selected] .kicker").inner_text() == marker,
                    "incorrect link",
                )
                if marker == "1b9ca5ee5":
                    check(
                        "未决 empty_tail、quoted_comma"
                        in page.locator("article[data-selected]").inner_text(),
                        "unknown check shown as failure",
                    )
                fits()
            check(n == len(rows) and npoints == 315, "unvisited path or reading")
            print(
                "offline report OK",
                n,
                "paths, five widths, two color schemes, no external requests",
            )
        finally:
            chrome.close()


if __name__ == "__main__":
    main()
