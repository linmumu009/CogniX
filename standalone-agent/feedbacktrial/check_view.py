"""Local-only UI smoke and numerical reconciliation across the whole interactive comparison."""
from playwright.sync_api import sync_playwright
from .design import HERE, check


def verify(path=HERE / "RESULTS.html"):
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-background-networking", "--disable-extensions"],
        )
        try:
            ctx = browser.new_context(offline=True, service_workers="block", permissions=[])
            page = ctx.new_page()
            page.set_default_timeout(4500)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on(
                "request", lambda q: errors.append(q.url) if not q.url.startswith("file:") else None
            )
            page.goto(path.resolve().as_uri())
            rows = page.locator("#data").evaluate("x=>JSON.parse(x.textContent).groups")
            check(len(rows) == 138, "group count")

            def select(key, value):
                page.locator("#" + key).select_option(value)

            def fits():
                check(page.evaluate("document.documentElement.scrollWidth<=innerWidth"), "overflow")
                check(not errors, str(errors))

            n = 0
            for width in (320, 390, 736, 1100, 1440):
                page.set_viewport_size(dict(width=width, height=920))
                page.emulate_media(color_scheme="dark" if width in (390, 1100) else "light")
                for panel in ("h", "n"):
                    select("panel", panel)
                    select("model", "")
                    select("rep", "")
                    sub = [x for x in rows if x["panel"] == panel]
                    for tier in ("three", "extended"):
                        select("tier", tier)
                        check(
                            page.locator("#example option").count() == len(sub), "filter mismatch"
                        )
                        for arm in "PSKA":
                            group = [
                                x["end"][arm if tier == "extended" or x["used"] == 2 else "P"]
                                for x in sub
                            ]
                            wanted = [
                                sum(z[k] for z in group)
                                for k in ("good", "ask", "wrong", "held", "requests", "tokens")
                            ]
                            texts = page.locator(
                                f".comp[data-arm={arm}] strong"
                            ).all_text_contents()
                            check(
                                wanted == [int(x.replace(",", "")) for x in texts],
                                "display mismatch",
                            )
                        if panel == "n":
                            check(
                                all(g["known_hit"] == g["exposed"] for g in sub),
                                "different triggers",
                            )
                        for code in (
                            ("P", "KS", "K", "AS", "A") if panel == "h" else ("P", "KS", "K", "A")
                        ):
                            arm = code[-1]
                            picked = []
                            for g in sub:
                                can = g["eligible"] and (tier == "extended" or g["used"] == 2)
                                trigger = g["known_hit"] if code[0] == "K" else g["exposed"]
                                picked.append(g["end"][arm if can and trigger else "P"])
                            safe = [r for r in picked if not r["conflict"]]
                            escaped = sum(
                                g["end"]["P"]["conflict"] and r["wrong"] and not r["conflict"]
                                for g, r in zip(sub, picked, strict=True)
                            )
                            expected = [sum(r[k] for r in safe) for k in ("good", "wrong")]
                            expected += [
                                sum(r[k] for r in picked) for k in ("reviewed", "conflict")
                            ]
                            expected.append(escaped)
                            got = page.locator(f"[data-policy='{code}']").get_attribute(
                                "data-values"
                            )
                            check(list(map(int, got.split(","))) == expected, "gate mismatch")
                        page.locator("#stops").evaluate("x=>x.open=true")
                        fits()
                    if width == 1100:
                        for g in sub:
                            select("example", g["group"])
                            got = page.locator("article a").all_text_contents()
                            check(got == [g["end"][a]["id"][:10] for a in "PSKA"], "unshown path")
                            check(
                                page.locator(".point").count() == len(g["points"]), "missing point"
                            )
                            n += len(got)
                    for mode in ["none"] if panel == "h" else ["none", "default"]:
                        if panel != "h":
                            select("mode", mode)
                        select("model", "Q")
                        select("rep", "1")
                        select("subset", "exposed")
                        fits()
                        select("subset", "")
                        page.locator("details summary").evaluate_all(
                            "(xs)=>xs.forEach(x=>x.click())"
                        )
                        fits()
            check(n == 552, "path count")
            for g in (rows[0], rows[-1]):
                for a in "PSKA":
                    tag = g["end"][a]["id"][:10]
                    page.goto(path.resolve().as_uri() + "#p-" + tag)
                    page.locator("#p-" + tag + ".focus").wait_for(state="visible")
                    check(page.locator("article.focus a").inner_text() == tag, "wrong link")
                    fits()
                    select("tier", "three")
                    fits()
            print("verified", n, "endpoints at five widths, both schemes, no external requests")
        finally:
            browser.close()


if __name__ == "__main__":
    verify()
