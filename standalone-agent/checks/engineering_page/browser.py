"""Optional local UI regression test. Requires Playwright for Python and a local Chrome."""

from __future__ import annotations

import argparse
from pathlib import Path

from engineering.runner import Data
from checks.engineering.ledger import check
from . import PAGE, dataset


def visit(page, data: Data, folder: Path | None) -> None:
    cnt = page.locator("#summary .rank-row")
    check(cnt.count() == 5, "missing clients")
    changes = 0
    shared = {r["block"] for r in data["rows"] if not r["repeat"] and r["arm"] != "plain"}
    shared.difference_update(
        r["block"] for r in data["rows"] if not r["ok"] and r["arm"] != "plain"
    )
    selections = (
        "directory",
        "preloaded",
        "preloaded_regular",
        "directory_regular",
        "cut",
        "common",
        "repeat",
        "all",
        "primary",
    )
    for sample in selections:
        page.select_option("#sample", value=sample)
        check(cnt.count() == (4 if sample in ("repeat", "all", "common") else 5), "wrong group")
        for row in cnt.all():
            arm = row.get_attribute("data-arm")
            records = [
                r
                for r in data["rows"]
                if r["arm"] == arm
                and (
                    sample == "all"
                    or (r["repeat"] and sample == "repeat")
                    or (
                        not r["repeat"]
                        and (
                            sample == "primary"
                            or (sample == "preloaded" and r["inline"])
                            or (sample == "directory" and not r["inline"])
                            or (sample == "common" and r["block"] in shared)
                            or (sample == "cut" and r["name"] in ("notice", "step"))
                            or (
                                sample == "preloaded_regular"
                                and r["inline"]
                                and r["name"] not in ("notice", "step")
                            )
                            or (
                                sample == "directory_regular"
                                and not r["inline"]
                                and r["name"] not in ("notice", "step")
                            )
                        )
                    )
                )
            ]
            check(
                row.locator(".scale b").inner_text().replace(",", "")
                == str(sum(r["n"] for r in records)),
                "wrong requests",
            )
            check(
                row.locator("b").first.inner_text()
                == f"{sum(r['ok'] for r in records)}/{len(records)}",
                "wrong passes",
            )
            missing = any(r.get("unmetered") for r in records)
            expected = f"{sum(r['tokens'] for r in records):,}" + ("*" if missing else "")
            check(row.locator(".used").inner_text() == expected, "wrong token coverage")
            if missing:
                check(page.locator("#missing").is_visible(), "missing usage has no notice")
    for width, height, mode in (
        (1320, 1080, "light"),
        (820, 1100, "light"),
        (390, 1020, "dark"),
        (320, 1180, "light"),
    ):
        page.set_viewport_size({"width": width, "height": height})
        page.emulate_media(color_scheme=mode)
        page.select_option("#job", value="step")
        page.select_option("#start", value="preloaded")
        page.locator("#traces button[data-arm='independent']").click()
        page.evaluate("window.scrollTo(0,0)")
        if folder:
            page.screenshot(path=folder / f"overview-{width}.png", full_page=True)
        page.locator("#change").evaluate("n=>n.open=true")
        page.locator("#steps").evaluate("n=>n.open=true")
        check(
            page.evaluate(
                "document.documentElement.scrollWidth<=document.documentElement.clientWidth"
            ),
            f"overflow at {width}",
        )
        if width == 390:
            page.select_option("#job", value="import")
            page.select_option("#start", value="directory")
            page.locator("#traces button[data-arm='deepseek']").click()
            check(
                page.evaluate(
                    "document.documentElement.scrollWidth<=document.documentElement.clientWidth"
                ),
                "long labels",
            )
            if folder:
                page.screenshot(path=folder / "detail-390.png", full_page=True)
    page.set_viewport_size({"width": 1260, "height": 900})
    # Use direct DOM controls to check all archived states without scroll delays.
    errors = page.evaluate(
        """() => {
      const errors=[], $=s=>document.getElementById(s);
      const set=(id,value)=>{const m=$(id);m.value=value;m.dispatchEvent(new Event('change'));};
      const raw=JSON.parse($('study').textContent);
      for(const name in raw.jobs){
        set('job',name);
        for(const o of [...$('start').options]){
          set('start',o.value);
          const next=raw.rows.filter(x=>x.name===name&&(x.repeat?'repeat':x.inline?'preloaded':'directory')===o.value);
          if(next.length!==$('traces').children.length)errors.push(name+' rows');
          for(const row of next){
            const button=[...$('traces').children].find(b=>b.dataset.arm===row.arm);
            button.click();
            for(const [i,s] of row.stages.entries()){
              set('phase',String(i));
              if(!$('version').textContent.includes(s.version)||!$('version').textContent.includes(row.key))errors.push(row.key+' version');
              if($('commands').querySelectorAll('.entry').length!==s.actions.length)errors.push(row.key+' commands');
              if(s.actions.some(a=>a.unknown)!==$('commands').textContent.includes('未报用量'))errors.push(row.key+' unmetered');
              if(Boolean(s.edges)!==Boolean($('checks').querySelector('.edge-note')))errors.push(row.key+' edges');
              if($('request').textContent!==raw.jobs[name].requests[i])errors.push(row.key+' task');
              if($('commands').querySelectorAll('.revision').length!==s.actions.filter(a=>a.edit).length)errors.push(row.key+' edits');
              if($('patch').querySelectorAll('script,img,iframe').length)errors.push(row.key+' injection');
              if(s.diff && [...$('patch').children].map(n=>n.textContent).join('\\n')!==s.diff)errors.push(row.key+' diff');
            }
          }
        }
      }
      const failed=raw.rows.filter(x=>!x.ok).map(x=>x.key);
      const visited=new Set();
      for(const _ of failed){$('next').click();visited.add($('version').textContent.split(' ')[0]);}
      if(failed.some(k=>!visited.has(k)))errors.push('failure navigation');
      const flagged=raw.rows.filter(r=>r.stages.some(s=>s.legacy.length));
      visited.clear();
      for (const _ of flagged) {
        $('legacy').click();
        if(!$('checks').textContent.includes('兼容性复查未过'))errors.push('missing compatibility flag');
        visited.add($('version').textContent.split(' ')[0]);
      }
      if(flagged.some(r=>!visited.has(r.key)))errors.push('compatibility navigation');
      const fixed=raw.rows.filter(r=>r.stages.some(s=>s.submitted&&s.actions.some(a=>a.result==='failed')));
      visited.clear();
      for(const _ of fixed){
        $('corrected').click();
        if(!$('steps').open||!$('commands').textContent.includes('检查失败'))errors.push('missing correction');
        visited.add($('version').textContent.split(' ')[0]);
      }
      if(fixed.some(r=>!visited.has(r.key)))errors.push('correction navigation');
      return errors;
    }"""
    )
    check(not errors, "browser states " + str(errors[:10]))
    key = data["rows"][0]["key"]
    page.evaluate("k=>{location.hash=k}", key)
    page.wait_for_function(
        "k=>document.getElementById('version').textContent.startsWith(k)", arg=key, timeout=4000
    )
    page.evaluate("location.hash=''")
    changes = sum(len(r["stages"]) for r in data["rows"])
    for link in page.locator(".cases a").all():
        key = link.get_attribute("href")[1:]
        link.click()
        page.wait_for_function(
            "k=>document.getElementById('version').textContent.startsWith(k)", arg=key, timeout=4000
        )
    print(len(data["rows"]), "rows,", changes, "stages,", len(selections), "selections, 4 widths")


def run(path: Path, data: Data, folder: Path | None = None) -> None:
    from playwright.sync_api import sync_playwright

    if folder:
        folder.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome", headless=True, args=["--disable-background-networking"]
        )
        try:
            page = browser.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
            page.on(
                "request",
                lambda r: errors.append("external dependency")
                if not r.url.startswith(("file:", "data:"))
                else None,
            )
            page.goto(path.absolute().as_uri())
            page.wait_for_selector("#summary .rank-row", timeout=6000)
            visit(page, data, folder)
            check(not errors, str(errors[:2]))
        finally:
            browser.close()


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--screens", type=Path)
    parsed = args.parse_args()
    run(PAGE, dataset(), parsed.screens)
