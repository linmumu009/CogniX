'use strict';
(() => {
  const paths = {
    puzzle: ['M4 4h6v2a2 2 0 0 0 4 0V4h6v6h-2a2 2 0 0 0 0 4h2v6h-6v-2a2 2 0 0 0-4 0v2H4v-6h2a2 2 0 0 0 0-4H4z'],
    assistant: ['M7 5h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-4l-3 3v-3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z','M8 10h.01M16 10h.01M10 14h4'],
    bookmark: ['M6 4h12v17l-6-4-6 4z'],
    history: ['M3 12a9 9 0 1 1 2.7 6.4M3 7v5h5m4-5v5l3 2'],
    quote: ['M10 7H4v7h5l-2 4m13-11h-6v7h5l-2 4'],
    'task-approval': ['M12 3 4.5 6v5c0 4.2 2.6 7.2 7.5 10 4.9-2.8 7.5-5.8 7.5-10V6z','M12 8.5V13m0 3h.01'],
    lock: ['M7 10V8a5 5 0 1 1 10 0v2M5 10h14v10H5zM12 14v2'],
    trash: ['M4 6h16M9 6V3h6v3M6 6l1 14h10l1-14M10 10v6m4-6v6'],
    'at-sign': ['M16 15v-3a4 4 0 1 0-4 4c1.4 0 2.6-.7 4-2v1a2.5 2.5 0 0 0 5 0v-3a9 9 0 1 0-4 7.4'],
    terminal: ['M5 7l5 5-5 5m8 0h6'],
    file: ['M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6'],
    table: ['M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9'],
    image: ['M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.1'],
    'image-voice': ['M3 6h10v12H3zM3 15l3-3 3 3 2-2 2 2M9 9h.01','M16 10v4m3-7v10m3-7v4'],
    microphone: ['M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z','M5 10v1a7 7 0 0 0 14 0v-1M12 18v3m-3 0h6'],
    'microphone-off': ['m3 3 18 18M9 10v1a3 3 0 0 0 5.1 2.1M9 6a3 3 0 0 1 6 0v2M5 10v1a7 7 0 0 0 11.4 5.4M19 10v1a7 7 0 0 1-.3 2M12 18v3m-3 0h6'],
    speaker: ['M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10'],
    'end-call': ['M3 14c0-2 4-5 9-5s9 3 9 5v2l-4 1-2-4H9l-2 4-4-1z'],
    upload: ['M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5'],
    alert: ['M12 4 3 20h18zM12 10v4m0 3h.1'],
    pin: ['m14 3 7 7-3 1.5-3 4.5H9l-1-1V9l4.5-3z','m8 16-5 5'],
    archive: ['M4 4h16v5H4zM5.5 9v11h13V9M10 13h4'],
    dock: ['M14 8h6v13H3V8h5m3-5v11m-4-4 4 4 4-4'],
    'window-return': ['M11 5H4v15h16v-7M13 4h7v7m0-7-9 9'],
    'dock-left': ['M4 5h16v14H4zM8 5v14m7-10-3 3 3 3'],
    'dock-right': ['M4 5h16v14H4zM16 5v14m-7-10 3 3-3 3'],
    expand: ['M9 4H4v5m11-5h5v5m0 6v5h-5M4 15v5h5'],
    collapse: ['M4 9h5V4m6 0v5h5m0 6h-5v5M4 15h5v5'],
    devices: ['M4 17H3V5h14v6M7 21h3m-1-4v4', 'M14 11h7v10h-7z'],
    incognito: ['M5 7h14M7 7l2-4h6l2 4M4 11a5 5 0 0 1 4-1l4 2 4-2a5 5 0 0 1 4 1v4a3 3 0 0 1-4 3l-4-2-4 2a3 3 0 0 1-4-3z','M7 14h2m6 0h2'],
    library: ['M4 4h4v16H4zM11 4h4v16h-4zM17 6l3-1 3 14-3 1z'],
    settings: ['M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1', 'M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0z'],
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
    'arrow-up': ['M12 19V5m-6 6 6-6 6 6'], 'arrow-down': ['M12 5v14m-6-6 6 6 6-6'], stop: ['M7 7h10v10H7z'],
    edit: ['m4 16-1 5 5-1L20 8l-4-4L4 16Zm10-10 4 4'],
    branch: ['M6 3v9a6 6 0 0 0 6 6h8m-4-4 4 4-4 4M6 6h6m-2-2 2 2-2 2'],
    'thumb-up': ['M7 10h-4v10h4zm0 0 4-7a2.6 2.6 0 0 1 2 2.6V9h5.7a2 2 0 0 1 2 2.4l-1.3 7A2 2 0 0 1 17.5 20H7'],
    'thumb-down': ['M7 14H3V4h4zm0 0 4 7a2.6 2.6 0 0 0 2-2.6V15h5.7a2 2 0 0 0 2-2.4l-1.3-7A2 2 0 0 0 17.5 4H7'],
    spark: ['m12 2 2.2 6.3L20 11l-5.8 2.6L12 20l-2.2-6.4L4 11l5.8-2.7z','m20 2 .6 1.4L22 4l-1.4.6L20 6l-.6-1.4L18 4l1.4-.6z'],
    code: ['m7 7-5 5 5 5m10-10 5 5-5 5m-4-13-2 16'], list: ['M9 6h12M9 12h9M9 18h7M3 6l1 1 2-3m-3 8 1 1 2-3m-3 8 1 1 2-3'],
    layers: ['m12 3 9 5-9 5-9-5z','m3 12 9 5 9-5m-18 4 9 5 9-5'],
    'agent-beacon': ['M12 3 21 12 12 21 3 12Z','M12 8v8m-4-4h8'],
    'agent-orbit': ['M20 12a8 8 0 1 1-8-8m0 16a8 8 0 0 0 6-13','M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM19 4h.01'],
    'agent-signal': ['M4 16v4h16v-4M5 12l4-4 4 4 6-7','M15 5h4v4'],
    'agent-lens': ['M5 6h14l2 6-2 6H5l-2-6z','M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
    'agent-sail': ['M5 19V5l14 14H5Z','m9 4 10 2 1 9M10 15h.01'],
    'agent-link': ['m8 4 5 5-5 5-5-5zM16 10l5 5-5 5-5-5z','m9 15 6-6'],
    x: ['m6 6 12 12M18 6 6 18'], check: ['m4 12 5 5L20 6'],
    chat: ['M20 15a3 3 0 0 1-3 3H9l-5 3v-5a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3z'],
    more: ['M4 12h1m6 0h1m6 0h1'], copy: ['M9 8h11v13H9zM5 16H3V3h12v2'],refresh:['M20 7v5h-5m5 0a8 8 0 1 0-2 6'],
    brand: ['M3.5 8 12 3l8.5 5-8.5 5-8.5-5v8l8.5 5v-8m8.5-5v8L12 21','M8 10.6l8.5-5M16.4 10.5v8']
  };
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [k,v] of Object.entries({class:'cognix-icon',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':name === 'brand' ? '2.2':'1.75','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(k,v);
    for (const d of paths[name] || []) {
      const p = document.createElementNS(ns, 'path'); p.setAttribute('d',d); svg.append(p);
    }
    return svg;
  }
  window.CognixIcon = icon;
  for (const el of document.querySelectorAll('[data-icon]')) el.append(icon(el.dataset.icon));
})();
