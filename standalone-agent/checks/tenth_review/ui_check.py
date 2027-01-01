"""Smoke the delivered local document without network, external links or model access."""
from __future__ import annotations
from playwright.sync_api import sync_playwright
from checks.engineering.ledger import check
from .reader import OUTPUT


def smoke(path=OUTPUT, preview=None):
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-background-networking", "--disable-extensions"],
        )
        try:
            for width, height in ((1400, 950), (390, 844)):
                ctx = browser.new_context(
                    offline=True,
                    service_workers="block",
                    viewport={"width": width, "height": height},
                )
                ctx.route(
                    "**/*", lambda r: r.continue_() if r.request.url == path.as_uri() else r.abort()
                )
                page = ctx.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.goto(path.as_uri())
                page.set_default_timeout(5000)
                check(
                    page.locator("#post [data-key]").count() == 3,
                    "expected three later differences",
                )
                if preview:
                    preview.mkdir(exist_ok=True, parents=True)
                    page.screenshot(path=str(preview / f"head-{width}.png"))
                page.locator('#post [data-key="b13-6522f86-independent"]').click()
                check("N/A." in page.locator("#body").inner_text(), "later example missing")
                check("+NaN" in page.locator(".risk").inner_text(), "direct call missing")
                check(page.locator("#body .observed tbody tr").count() == 18, "incomplete evidence")
                check(
                    page.locator("#detail").evaluate("e=>e.scrollWidth<=e.clientWidth+1"),
                    "dialog overflow",
                )
                if preview:
                    page.screenshot(path=str(preview / f"case-{width}.png"))
                page.locator("#close").click()
                page.locator("#filter").select_option("later")
                check(0 < page.locator(".matrix tbody tr").count() < 10, "bad later selection")
                page.locator("#clear").click()
                for mode, n in [
                    ("primary", 32),
                    ("cold", 16),
                    ("common", 16),
                    ("repeat", 8),
                    ("all", 40),
                ]:
                    page.locator('[data-scope="' + mode + '"]').click()
                    check(page.locator(".matrix tbody tr").count() == n, "case count")
                    check(
                        page.evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),
                        "page overflow",
                    )
                check(page.locator("#rep-summary tbody tr").count() == 4, "second draft comparison")
                page.locator("#rep-case").select_option(index=2)
                page.locator("#rep-arm").select_option("no-repair")
                check("没有后续操作" in page.locator("#rep-detail").inner_text(), "abandoned draft")
                page.locator("#rep-detail [data-key]").click()
                check(page.locator("#location").count() == 1, "missing reading diagnosis")
                page.locator("#close").click()
                page.locator('[data-arm="no-resume"]').click()
                check(page.locator("#variant").input_value() == "no-resume", "switch navigation")
                page.locator("#project").select_option("format")
                page.locator("#filter").select_option("fault")
                check(0 < page.locator(".matrix tbody tr").count() < 20, "filter intersection")
                page.locator("#clear").click()
                control = page.locator(".matrix tbody tr").first.locator("button.cell").first
                key = control.get_attribute("data-key")
                control.click()
                check(
                    page.locator("#detail").is_visible() and page.url.endswith("#" + key), "detail"
                )
                page.locator("#change-arm").select_option(index=2)
                check(page.locator("#change-arm").input_value().endswith("deepseek"), "arm change")
                page.locator("#close").click()
                check(not page.locator("#detail").is_visible(), "close")
                page.goto(path.as_uri() + "#" + key)
                page.reload()
                check(page.locator("#detail").is_visible(), "permalink")
                page.keyboard.press("Escape")
                check(not errors, "script errors " + repr(errors))
                print(width, height, "ok", browser.version)
                ctx.close()
        finally:
            browser.close()


if __name__ == "__main__":
    smoke()
