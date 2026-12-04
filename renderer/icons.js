'use strict';
(() => {
  const paths = {
    calendar: ['M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z','M7 3v4m10-4v4M3 10h18M7 14h4'],
    waveform: ['M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4'],
    globe: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0','M3 12h18M12 3c4 4 4 14 0 18-4-4-4-14 0-18z'],
    link: ['m10 13 4-4','m8 16-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0','m16 8 1-1a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0'],
    'square-plus': ['M15 3H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V9', 'm11 13 1-4 7-7 3 3-7 7z'],
    plus: ['M12 5v14M5 12h14'], search: ['M20 20l-4.3-4.3','M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0'],
    sliders: ['M3 6h4m5 0h9M3 17h10m5 0h3','M12 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0m6 11a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0'],
    'chevron-left': ['m15 5-7 7 7 7'], 'chevron-right': ['m9 5 7 7-7 7'], 'chevron-down': ['m6 9 6 6 6-6'],
    panel: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm4 0v16'],
    folder: ['M3 7V5a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v2M3 8h17a1 1 0 0 1 1 1l-2 10a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2z'],
    'arrow-up': ['M12 19V5m-6 6 6-6 6 6'], stop: ['M7 7h10v10H7z'],
    spark: ['m12 2 2.2 6.3L20 11l-5.8 2.6L12 20l-2.2-6.4L4 11l5.8-2.7z','m20 2 .6 1.4L22 4l-1.4.6L20 6l-.6-1.4L18 4l1.4-.6z'],
    code: ['m7 7-5 5 5 5m10-10 5 5-5 5m-4-13-2 16'], list: ['M9 6h12M9 12h9M9 18h7M3 6l1 1 2-3m-3 8 1 1 2-3m-3 8 1 1 2-3'],
    layers: ['m12 3 9 5-9 5-9-5z','m3 12 9 5 9-5m-18 4 9 5 9-5'],
    x: ['m6 6 12 12M18 6 6 18'], check: ['m4 12 5 5L20 6'],
    chat: ['M20 15a3 3 0 0 1-3 3H9l-5 3v-5a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3z'],
    more: ['M4 12h1m6 0h1m6 0h1'], copy: ['M9 8h11v13H9zM5 16H3V3h12v2'],refresh:['M20 7v5h-5m5 0a8 8 0 1 0-2 6'],
    brand: ['M21 14 12 19 3 14v-4l9-5 9 5-9 5-5-2.8','M21 18l-9 5-9-5']
  };
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [k,v] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':name === 'brand' ? '2.3':'1.65','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(k,v);
    for (const d of paths[name] || []) {
      const p = document.createElementNS(ns, 'path'); p.setAttribute('d',d); svg.append(p);
    }
    return svg;
  }
  window.CognixIcon = icon;
  for (const el of document.querySelectorAll('[data-icon]')) el.append(icon(el.dataset.icon));
})();
