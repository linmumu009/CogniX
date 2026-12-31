"""Exercise every record, range and round in a network-denied, disposable browser context."""

import argparse
from pathlib import Path

from checks.engineering.ledger import check
from . import view


def verify(html, preview=None):
    from playwright.sync_api import sync_playwright

    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="chrome",
            headless=True,
            chromium_sandbox=True,
            args=["--disable-extensions", "--disable-background-networking"],
        )
        try:
            ctx = browser.new_context(
                offline=True,
                service_workers="block",
                permissions=[],
                viewport={"width": 1340, "height": 930},
                reduced_motion="reduce",
            )
            ctx.route("**/*", lambda route: route.abort())
            page = ctx.new_page()
            page.set_default_timeout(3500)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("request", lambda req: errors.append(req.url[:70]))
            page.on(
                "console",
                lambda msg: errors.append(msg.text[:100]) if msg.type == "error" else None,
            )
            page.set_content(html)
            if preview:
                preview.mkdir(parents=True, exist_ok=True)

            def capture(tag):
                if preview:
                    page.screenshot(path=preview / (tag + ".png"), full_page=True)
                check(
                    page.evaluate("document.documentElement.scrollWidth<=innerWidth"),
                    "overflow " + tag,
                )

            capture("overview")
            check(page.locator("#scope").input_value() == "expanded", "stale initial score")
            check(page.locator("#bars .chart-row").count() == 3, "wrong arms")
            counts = page.evaluate(
                """()=>{
              const q=s=>document.querySelector(s),
                    click=s=>{const node=q(s);if(!node||node.disabled)throw Error(s);node.click()},
                    change=(s,k)=>{const node=q(s);node.value=k;node.dispatchEvent(new Event('change'))}
              const src=JSON.parse(q('#payload').textContent)
              let rows=0,shots=0,rechecks=0
              for(const source of ['all','live','paired']){
                click('[data-source='+source+']')
                const options=src.rows.filter(r=>source==='all'||(r.origin==='live')===(source==='live'))
                if(q('#sample').options.length!==options.length)throw Error('filtered list')
                for(const sc of ['expanded','audit','outside','outcome']){
                  change('#scope',sc)
                  const arms=['public','fixed','joint']
                  arms.forEach((a,j)=>{
                    const visible=options.filter(r=>!r.screen)
                    const n=visible.filter(r=>sc==='expanded'?
                        r.audit[a].outcome==='good'&&!src.extra.changed[a].includes(r.id):
                        (sc==='audit'?r.audit[a].outcome:r.checks[a][sc])==='good').length
                    if(sc==='expanded'&&source==='all'&&n!==src.extra.revised[a].good)throw Error('expanded')
                    const bar=q('#bars').children[j]
                    if(!bar.querySelector('small').textContent.startsWith('合格 '+n+'　')) throw Error('aggregate')
                  })
                }
                const sets=src.matches[source==='paired'?'controlled':source]
                for(const basis of ['expanded','outcome'])for(const end of ['fixed','local']){
                  change('#scope',basis)
                  click('[data-end='+end+']')
                  const arms=['fixed','local','model','joint','select','reverse']
                  arms.forEach((arm,i)=>{
                    const id=arm+'.'+end
                    const values={...sets[id]}
                    if(basis==='expanded'){
                      const coverage=src.extra.coverage
                      const n=(coverage.changed[id]||[]).filter(k=>options.some(r=>r.id===k)).length
                      values.good-=n
                      values.miss=(values.miss||0)+n
                      if(source==='all'&&coverage.totals[id].good!==values.good)throw Error('regrade mismatch')
                    }
                    const counts=['good','miss','hold','consulted','calls','tokens'].map(k=>values[k]||0)
                    if(counts[0]+counts[1]+counts[2]!==values.green)throw Error('overlap')
                    const shown=[...q('#matched').children[i+1].querySelectorAll('span')]
                    if(shown.length!==counts.length)throw Error('incomplete matched counts')
                    shown.forEach((cell,j)=>{
                      const expected=counts[j].toLocaleString('zh-CN')+(j===0?' / '+values.green:'')
                      if(cell.textContent!==expected)throw Error('matched count mismatch')
                    })
                  })
                }
                if(source!=='all')continue
                for(const r of options){
                  rows++
                  change('#sample',r.id)
                  if(r.screen){ if(!q('#record').hidden)throw Error('screened');continue }
                  for(const arm of ['fixed','joint']){
                    click('[data-path='+arm+']')
                    const path=r.checks[arm]
                    if(!q('#meta .'+path.outcome))throw Error('action mismatch')
                    for(const phase of ['first','after']){
                      if(!path[phase])continue
                      click('[data-round='+phase+']')
                      if(phase==='after')rechecks++
                      const tests=path[phase].tests
                      if(tests.length!==q('#points').children.length)throw Error('wrong interventions')
                      tests.forEach((t,n)=>{
                        q('#points').children[n].click()
                        const shown=JSON.parse(q('#contrast .challenge pre').textContent)
                        if(JSON.stringify(shown)!==JSON.stringify(t.input))throw Error('wrong point')
                        if(path[phase].index===n&&!q('#receipt').textContent.includes(path[phase].proof))throw Error('missing proof')
                        shots++
                      })
                    }
                  }
                }
              }
              return {rows,shots,rechecks}
            }"""
            )
            page.locator("[data-source=all]").click()
            page.locator("#next").click()
            page.locator("#prev").click()
            page.locator("#more summary").click()
            if page.locator("#late").is_visible():
                page.locator("#late summary").click()
            capture("details")
            page.locator("#to-fold").click()
            check(
                page.locator("#fold").is_visible()
                and page.locator("#scope").input_value() == "expanded",
                "fold view",
            )
            capture("fold")
            observations = page.evaluate(
                """()=>{
                  const q=s=>document.querySelector(s),d=JSON.parse(q('#payload').textContent).extra
                  let checked=0
                  for(const key of ['original','edit']){
                    q('[data-which='+key+']').click()
                    const w=d.witness
                    const cases=key==='original'?d.four.map(x=>[x.input,x.library,x.current,x.constant,x.indent]):
                        w.after.map((x,i)=>[x.input,x.reference.value.output,w.before[i].actual.value.output,x.actual.value.output])
                    for(let i=0;i<4;i++){
                      q('[data-corner="'+i+'"]').click()
                      const actual=[...q('#inspect-fold').querySelectorAll('pre')].map(p=>JSON.parse(p.textContent))
                      if(JSON.stringify(actual)!==JSON.stringify(cases[i]))throw Error('wrong line-break case')
                      const bad=actual.slice(2).filter(x=>x!==actual[1]).length
                      if(q('#inspect-fold').querySelectorAll('.changed').length!==bad)throw Error('wrong program highlighted')
                      checked++
                    }
                    const ranks=key==='edit'?d.discovery:d.ranks
                    if(!q('#example-found .rank-report').textContent.includes('第 '+ranks[0]+' 项'))throw Error('rank shown')
                  }
                  return checked
                }"""
            )
            capture("new-error")
            page.locator("[data-tab=order]").click()
            for n in (1, 3, 6):
                page.locator(f'[data-n="{n}"]').click()
                check(page.locator("#ranks .chart-row").count() == 7, "missing rankings")
            capture("order")
            page.locator("[data-tab=match]").click()
            for k in ("fixed", "local"):
                page.locator("[data-end=" + k + "]").click()
                check(page.locator("#matched .m-row").count() == 7, "incomplete matched results")
            capture("match")
            page.locator("[data-tab=old]").click()
            check(page.locator(".history-card").count() == 2, "wrong historical cases")
            check("无权" in page.locator("#history").text_content(), "unlicensed veto")
            page.locator("[data-right=wide]").click()
            check(page.locator(".history-card .mark").count() == 2, "missing authority")
            capture("authority")
            page.locator("[data-study=finite]").click()
            capture("grid")
            cells = page.evaluate(
                """()=>{
                const q=s=>document.querySelector(s)
                const doc=JSON.parse(q('#payload').textContent).grid
                const choose=(s,i)=>{q(s).value=i;q(s).dispatchEvent(new Event('change'))}
                let total=0
                for(const k of ['cover','retained','fixed','neighborhood','local']){
                  choose('#last',k)
                  for(const [i,v] of ['public','fixed','joint'].entries()){
                    const result=doc.summary.delivery[v==='public'?v:v+'.'+k]
                    const expected='合格 '+(result.good||0)+'　漏放 '+(result.miss||0)+'　暂缓 '+(result.hold||0)
                    if(!q('#finite-bars').children[i].querySelector('small').textContent.startsWith(expected))throw Error('grid summary')
                  }
                }
                const first=q('#exam').value
                for(const x of doc.rows){
                  choose('#exam',x.id)
                  if(!!x.screen!==q('#observations').hidden)throw Error('eligible')
                  if(x.screen)continue
                  for(const a of ['fixed','joint']){
                    q('[data-pick='+a+']').click()
                    const arm=x.arms[a]
                    const decision=arm.choices.local.state
                    if(!q('#f-meta .'+decision))throw Error('grid result mismatch')
                    if(q('#map').children.length!==x.size)throw Error('grid size')
                    const known=new Set(x.public.concat(arm.tested,arm.rechecks.local||[]))
                    for(let i=0;i<x.size;++i){
                      const btn=q('#map').children[i]
                      if(btn.classList.contains('active-test')!==known.has(i))throw Error('unseen mark')
                      btn.click()
                      const pre=q('#cell-info').querySelectorAll('pre')
                      if(JSON.stringify(JSON.parse(pre[0].textContent))!==JSON.stringify(x.base[i].input))throw Error('grid value')
                      if(arm.after){
                        const cls=arm.effects.introduced.includes(i)?'introduced':
                           arm.effects.fixed.includes(i)?'fixed':arm.effects.persistent.includes(i)?'persistent':
                           arm.effects.unresolved.includes(i)?'unknown':'stable'
                        if(!btn.classList.contains('cf-'+cls)||pre.length!==4)throw Error('grid repair')
                      }else if(pre.length!==3)throw Error('original')
                      total++
                    }
                  }
                }
                choose('#exam',first)
                return total
              }"""
            )
            for width in (320, 393, 768):
                page.set_viewport_size({"width": width, "height": 777})
                page.locator("[data-study=finite]").click()
                capture("grid" + str(width))
                page.locator("[data-study=early]").click()
                for tab in ("case", "order", "old", "match", "fold"):
                    page.locator("[data-tab=" + tab + "]").click()
                    capture(tab + str(width))
            check(not errors, "runtime, network or injection issue " + str(errors[:2]))
            print("verified", browser.version, counts, "finite", cells, "fold", observations)
        finally:
            browser.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--preview", type=Path)
    args = p.parse_args()
    verify(view.HTML.read_text("utf8"), args.preview)
