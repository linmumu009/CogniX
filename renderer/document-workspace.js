'use strict';

window.CognixDocumentView = Object.freeze({
  zoom(owner, label = uiText('预览缩放','Preview zoom')) {
    const wrapper = element('label','document-zoom');
    const select = element('select','project-select');
    select.setAttribute('aria-label',label);
    select.title = label;
    for (const level of [75,100,125,150,200]) select.add(new Option(level+'%',String(level)));
    select.value = '100';
    select.onchange = () => owner.style.setProperty('--document-scale',String(Number(select.value)/100));
    wrapper.append(select);
    return wrapper;
  },
});
