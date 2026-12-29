'use strict';

(() => {
  const inset = 8, gap = 5;
  let active, tipAnchor, tipTimer;

  function usable(node) {
    return node?.isConnected && !node.disabled && node.getClientRects().length;
  }

  function clamp(value, min, max) {return Math.max(min,Math.min(value,max));}

  function place(panel,box,topEnd = false) {
    const {clientWidth:width,clientHeight:height} = document.documentElement;
    const w = panel.offsetWidth;
    const left = !topEnd && box.left + w <= width - inset ? box.left : box.right - w;
    const below = box.bottom + gap, above = box.top - gap;
    const roomBelow = height - inset - below, roomAbove = above - inset;
    // Read the content height even when a previous placement capped the menu.
    const needed = panel.scrollHeight + panel.offsetHeight - panel.clientHeight;
    const opensBelow = topEnd ? needed > roomAbove && roomBelow > roomAbove :
      needed <= roomBelow || needed > roomAbove && roomBelow >= roomAbove;
    const room = opensBelow ? roomBelow : roomAbove;
    const fitsByAnchor = room >= Math.min(needed, 48);
    if (panel.classList.contains('surface-menu') && fitsByAnchor) panel.style.maxHeight = room+'px';
    else panel.style.removeProperty('max-height');
    const h = panel.offsetHeight;
    panel.style.left = clamp(left,inset,width-w-inset)+'px';
    panel.style.top = clamp(opensBelow ? below : above-h,inset,height-h-inset)+'px';
    panel.dataset.placement = opensBelow ? 'below' : 'above';
  }

  function placeChild() {
    const {panel,owner} = active.child;
    const root = active.panel.getBoundingClientRect(), row = owner.getBoundingClientRect();
    const {clientWidth:width,clientHeight:height} = document.documentElement;
    panel.style.removeProperty('width');
    const ideal = panel.offsetWidth;
    const start = root.left - gap - inset, end = width - root.right - gap - inset;
    const right = end >= ideal || (start < ideal && end >= start);
    const room = right ? end : start;
    if (room >= 110) {
      panel.style.width = Math.min(ideal,room)+'px';
      panel.style.left = (right ? root.right+gap : root.left-gap-panel.offsetWidth)+'px';
      panel.style.top = clamp(row.top,inset,height-panel.offsetHeight-inset)+'px';
      panel.dataset.placement = right ? 'right' : 'left';
    } else {
      // At extreme zoom there may be room for only one full-width level.
      // Keep the root present but covered by a full-width sublevel.
      panel.style.width = width - inset*2+'px';
      panel.style.left = inset+'px';
      panel.style.top = clamp(row.top,inset,height-panel.offsetHeight-inset)+'px';
      panel.dataset.placement = 'stack';
    }
  }

  function shutChild(restore) {
    if (!active?.child) return;
    const {panel,owner} = active.child;
    active.child = null;
    panel.hidePopover();
    panel.remove();
    owner.setAttribute('aria-expanded','false');
    if (restore && usable(owner)) owner.focus({preventScroll:true});
  }

  function dismiss(restore = true) {
    if (!active) return;
    shutChild(false);
    if (tipAnchor) hideTip();
    const {anchor,panel,returnTo} = active;
    active = null;
    panel.hidePopover();
    panel.remove();
    if (anchor.getAttribute('aria-haspopup') === 'menu') anchor.setAttribute('aria-expanded','false');
    const restoreFocus = () => {
      const target = usable(anchor) ? anchor : returnTo?.();
      if (usable(target)) target.focus({preventScroll:true});
    };
    if (restore) restoreFocus();
    return restoreFocus;
  }

  function enabled(panel) {return [...panel.querySelectorAll('button:not(:disabled)')];}

  function focusRow(row) {
    row?.focus({preventScroll:true});
    row?.scrollIntoView({block:'nearest',inline:'nearest'});
  }

  function menuPanel(id,label) {
    const panel = element('div','surface-menu');
    panel.id = id;
    panel.popover = 'manual';
    panel.setAttribute('role','menu');
    panel.setAttribute('aria-label',label);
    panel.tabIndex = -1;
    return panel;
  }

  function submenu(owner,entry) {
    if (active.child?.owner === owner) {
      focusRow(enabled(active.child.panel)[0]);
      return;
    }
    shutChild(false);
    const panel = menuPanel('workspaceSubmenu',entry.label);
    panel.classList.add('surface-submenu');
    active.child = {panel,owner};
    owner.setAttribute('aria-expanded','true');
    build(panel,entry.children);
    document.body.append(panel);
    panel.showPopover();
    placeChild();
    focusRow(enabled(panel)[0] || panel);
  }

  function build(panel,entries) {
    for (const entry of entries) {
      if (entry.separator) {
        const line = element('div','surface-menu-divider');
        line.setAttribute('role','separator');
        panel.append(line);
        continue;
      }
      const row = button('', 'surface-menu-item', () => {
        if (entry.children) {submenu(row,entry);return;}
        dismiss();
        entry.action();
      });
      if (entry.id) row.id = entry.id;
      if (entry.icon) row.append(CognixIcon(entry.icon));
      const label = element('span','surface-menu-label',entry.label);
      if (entry.description) {
        const detail = element('small','surface-menu-description',entry.description);
        detail.id = panel.id+'-description-'+panel.childElementCount;
        row.setAttribute('aria-label',entry.label);
        row.setAttribute('aria-describedby',detail.id);
        label.append(detail);
      }
      row.append(label);
      if (entry.hint) {
        row.dataset.surfaceHint = entry.hint;
        row.setAttribute('aria-description',entry.hint);
        row.append(CognixIcon('task-approval'));
      }
      row.setAttribute('role',entry.checked === undefined ? 'menuitem' : 'menuitemradio');
      if (entry.checked !== undefined) {
        row.setAttribute('aria-checked',String(entry.checked));
        if (entry.checked) {
          const check = CognixIcon('check');
          check.classList.add('surface-menu-check');
          row.append(check);
        }
      }
      row.tabIndex = -1;
      row.disabled = Boolean(entry.disabled);
      if (entry.current) row.setAttribute('aria-current','true');
      if (entry.danger) row.dataset.danger = '';
      if (entry.children) {
        row.setAttribute('aria-haspopup','menu');
        row.setAttribute('aria-expanded','false');
        row.setAttribute('aria-controls','workspaceSubmenu');
        row.append(CognixIcon('chevron-right'));
      }
      row.addEventListener('pointerenter',() => {
        // Moving into a different root row closes its neighbour's sublevel.
        if (active?.panel === panel && active.child?.owner !== row) shutChild(false);
      });
      panel.append(row);
    }
  }

  function open(anchor,label,entries,{point,returnTo,matchWidth,heading,note,topEnd} = {}) {
    const same = active?.anchor === anchor && !point;
    dismiss(false);
    hideTip();
    if (same || !usable(anchor)) return;
    const panel = menuPanel('workspaceMenu',label);
    active = {panel,anchor,point,returnTo,matchWidth,topEnd};
    if (topEnd) panel.classList.add('surface-menu-top-end');
    if (anchor.getAttribute('aria-haspopup') === 'menu') anchor.setAttribute('aria-expanded','true');
    if (heading || note) panel.classList.add('surface-menu-with-note');
    if (heading) panel.append(element('p','surface-menu-heading',heading));
    if (note) {
      const message = element('p','surface-menu-note',note);
      message.id = panel.id+'-note';
      panel.setAttribute('aria-describedby',message.id);
      panel.append(message);
    }
    build(panel,entries);
    (anchor.closest('dialog') || document.body).append(panel);
    panel.showPopover();
    positionMenus();
    if (active) {
      const rows = enabled(panel);
      focusRow(rows.find(row => row.getAttribute('aria-checked') === 'true') || rows[0] || panel);
    }
  }

  function positionMenus() {
    if (!active) return;
    if (!usable(active.anchor)) {dismiss();return;}
    const alignment = usable(active.matchWidth) ? active.matchWidth : active.anchor;
    const anchorBox = alignment.getBoundingClientRect();
    const scrollArea = active.anchor.closest('#sessions,#thread,#composerApprovalCards')?.getBoundingClientRect();
    if (!active.point && scrollArea && (anchorBox.bottom <= scrollArea.top || anchorBox.top >= scrollArea.bottom)) {
      dismiss(false);
      return;
    }
    const point = active.point;
    if (alignment !== active.anchor) active.panel.style.width = Math.min(anchorBox.width,document.documentElement.clientWidth-2*inset)+'px';
    place(active.panel,point ? {left:point.x,right:point.x,top:point.y,bottom:point.y} : anchorBox,active.topEnd);
    if (active.child) placeChild();
  }

  function menuKeys(event) {
    if (!active || event.isComposing) return false;
    const {key} = event;
    const inChild = active.child?.panel.contains(event.target);
    const panel = inChild ? active.child.panel : active.panel;
    const rows = enabled(panel), current = rows.indexOf(event.target);
    if (key === 'Tab') {dismiss();return true;}
    if (key === 'Escape' || key === 'ArrowLeft' && inChild) {
      if (active.child) shutChild(true); else dismiss();
    } else if (key === 'ArrowRight' && event.target.getAttribute?.('aria-haspopup') === 'menu') event.target.click();
    else if (key === 'Home') focusRow(rows[0]);
    else if (key === 'End') focusRow(rows.at(-1));
    else if (key === 'ArrowDown') focusRow(rows[(current+1)%rows.length]);
    else if (key === 'ArrowUp') focusRow(rows[(current > 0 ? current-1 : rows.length-1)]);
    else if (!event.altKey && !event.ctrlKey && !event.metaKey && key.length === 1 && key !== ' ') {
      const ordered = [...rows.slice(current+1),...rows.slice(0,current+1)];
      focusRow(ordered.find(row => row.textContent.trim().toLocaleLowerCase().startsWith(key.toLocaleLowerCase())));
    } else return false;
    event.preventDefault();
    return true;
  }

  function hideTip() {
    clearTimeout(tipTimer);
    tipAnchor = null;
    const tip = $('surfaceTooltip');
    if (tip.matches(':popover-open')) tip.hidePopover();
  }

  function refreshTip() {
    const anchor = tipAnchor;
    const thread = anchor?.closest('#thread');
    if (!thread || !anchor.matches(':focus-visible') || anchor !== document.activeElement) {hideTip();return;}
    const box = anchor.getBoundingClientRect();
    const area = thread.getBoundingClientRect();
    if (box.bottom <= area.top || box.top >= area.bottom) {hideTip();return;}
    const tip = $('surfaceTooltip');
    if (tip.matches(':popover-open')) place(tip,box);
  }

  function scheduleTip(anchor) {
    if (anchor === tipAnchor) return;
    hideTip();
    if (!anchor?.dataset.surfaceHint || (active && !active.panel.contains(anchor)) || document.querySelector('dialog[open]')) return;
    tipAnchor = anchor;
    tipTimer = setTimeout(() => {
      if (!usable(anchor)) return;
      const tip = $('surfaceTooltip');
      tip.textContent = anchor.dataset.surfaceHint;
      tip.showPopover();
      const box = anchor.getBoundingClientRect();
      const menu = anchor.closest('.surface-menu');
      if (!menu) return place(tip,box);
      const rect = menu.getBoundingClientRect();
      const {clientWidth:w,clientHeight:h} = document.documentElement;
      if (rect.right+gap+tip.offsetWidth > w-inset && rect.left-gap-tip.offsetWidth < inset)
        return place(tip,rect,true);
      tip.style.left = (rect.right+gap+tip.offsetWidth <= w-inset ? rect.right+gap : rect.left-gap-tip.offsetWidth)+'px';
      tip.style.top = clamp(box.top+(box.height-tip.offsetHeight)/2,inset,h-tip.offsetHeight-inset)+'px';
    },350);
  }

  function wire() {
    let restoreAfterClick;
    document.addEventListener('keydown',event => {
      if (menuKeys(event)) {event.stopPropagation();return;}
      if (event.key === 'Escape' && tipAnchor) {
        const visible = $('surfaceTooltip').matches(':popover-open');
        hideTip();
        if (visible) {event.preventDefault();event.stopPropagation();}
      }
    },true);
    document.addEventListener('pointerdown',event => {
      hideTip();
      restoreAfterClick = null;
      if (active && ![active.anchor,active.panel,active.child?.panel].some(node => node?.contains(event.target)))
        restoreAfterClick = dismiss(false);
    },true);
    document.addEventListener('click',() => {
      const restore = restoreAfterClick;
      restoreAfterClick = null;
      if (restore) queueMicrotask(() => {
        if (document.activeElement === document.body && !active && !document.querySelector('dialog[open]')) restore();
      });
    },true);
    document.addEventListener('focusin',event => {
      if (active && ![active.anchor,active.panel,active.child?.panel].some(node => node?.contains(event.target)))
        dismiss(false);
      if (event.target.matches(':focus-visible')) scheduleTip(event.target.closest('[data-surface-hint]'));
      else hideTip();
    });
    document.addEventListener('focusout',event => {
      if (event.target === tipAnchor) hideTip();
    });
    document.addEventListener('pointerover',event => scheduleTip(event.target.closest('[data-surface-hint]')));
    document.addEventListener('pointerout',event => {
      if (tipAnchor?.contains(event.target) && !tipAnchor.contains(event.relatedTarget)) hideTip();
    });
    window.addEventListener('resize',() => {hideTip();positionMenus();});
    document.addEventListener('cognix:preferences',positionMenus);
    document.addEventListener('scroll',event => {
      if (!event.target.closest?.('.surface-menu')) {refreshTip();positionMenus();}
      else if (active?.panel === event.target && active.child) shutChild(true);
    },true);
    document.addEventListener('cognix:language',() => {hideTip();dismiss();});
  }

  window.CognixSurfaces = {open,dismiss,hideTip,wire,reconcile:positionMenus};
})();
