"""Optional Playwright smoke test of the self-contained, offline report."""

from __future__ import annotations

import argparse
from pathlib import Path

from checks.engineering.ledger import check
from .page import PAGE


def verify(path: Path, shots: Path | None = None):
    from playwright.sync_api import sync_playwright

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
            errors = []
            http = []
            page.on("pageerror", lambda error: errors.append(str(error)[:200]))
            page.on(
                "console",
                lambda msg: errors.append(msg.text[:200]) if msg.type == "error" else None,
            )
            page.on(
                "request",
                lambda req: http.append(req.method) if not req.url.startswith("file:") else None,
            )

            def sized():
                check(
                    page.evaluate("document.documentElement.scrollWidth<=innerWidth+1"),
                    "horizontal page overflow",
                )
                check(
                    not errors and not http,
                    "external dependency or rendering error " + str(errors[:2]),
                )

            def shot(name):
                sized()
                if shots:
                    shots.mkdir(exist_ok=True, parents=True)
                    page.screenshot(path=str(shots / (name + ".png")))

            def click(view):
                page.locator('[data-view="' + view + '"]').click()
                sized()

            for size in (1280, 390):
                label = str(size)
                page.set_viewport_size({"width": size, "height": 890})
                page.goto(path.as_uri())
                check(page.locator("#body .hero").count() == 1, "no overview " + str(errors[:2]))
                shot("compare" + label)
                for panel in ("historical", "fresh", "paired"):
                    page.locator('[data-panel="' + panel + '"]').click()
                    for level in (
                        ["formal", "broader"]
                        if panel == "historical"
                        else ["formal", "broader", "additional"]
                    ):
                        page.select_option("#level", level)
                        sized()
                        check("份入组" in page.locator("#description").inner_text(), "no entry count")
                page.select_option("#level", "formal")
                page.select_option("#wave", "2")
                page.select_option("#wave", "")
                click("inspect")
                page.locator('select[aria-label="筛选结果"]').select_option("found")
                if page.locator(".stack button").count() == 0:
                    page.locator('select[aria-label="筛选结果"]').select_option("")
                check(page.locator(".stack button").count() > 0, "no pairs")
                page.locator(".stack button").first.click()
                shot("inspect" + label)
                for detail in ("source", "score", "usage", "evidence"):
                    page.locator('[data-detail="' + detail + '"]').click()
                    sized()
                page.locator(".sidebar input").fill("no-such-code-000")
                check(not page.locator(".stack button").count(), "search returned an unknown id")
                page.locator(".sidebar input").fill("")
                click("transfer")
                page.locator("#body select").select_option("left")
                check(
                    page.locator("tbody tr").count() == 11, "wrong fixed and repository comparison"
                )
                page.locator("#body summary").first.click()
                sized()
                page.locator("#body details[open] button").first.click()
                check(page.locator(".detail .tabs").count() == 1, "source navigation")
                click("cost")
                page.locator('input[type="range"]').fill("10")
                check("1%" == page.locator("#body .big").inner_text(), "cost change")
                sized()
                click("method")
                page.locator("#body select").select_option("lines")
                page.get_by_text("误作旧行为不变", exact=True).click()
                check(page.get_by_text("重复成立的误报", exact=True).count() == 1, "wrong intent example")
                check(page.locator(".rule").count() == 8, "missing rule")
                page.locator("#body table").nth(2).locator("button").first.click()
                check("#g" in page.url, "sample link")
                page.reload()
                sized()
                check(page.locator(".detail").count() == 1, "lost sample")
                click("compare")
                page.locator('[data-panel="paired"]').click()
                sized()
            print(
                "offline report",
                browser.version,
                "desktop and phone OK",
                len(errors),
                "errors",
                len(http),
                "network requests",
            )
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--shots", action="store_true")
    parser.add_argument("--preview", action="store_true")
    options = parser.parse_args()
    root = PAGE.parent / "runs"
    verify(
        root / "green-fixture/preview.html" if options.preview else PAGE,
        root / ("green-fixture" if options.preview else "green-shots") if options.shots else None,
    )
