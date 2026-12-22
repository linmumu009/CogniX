'use strict';
const {fontName} = require('./local-fonts.cjs');
const presets = {
  cognix:{Light:['#28614f','#ffffff','#292929','#0169cc'],Dark:['#93cfb8','#191919','#f0f0f0','#339cff']},
  graphite:{Light:['#1a1c1f','#ffffff','#1a1c1f','#0169cc'],Dark:['#f4f5f7','#19191a','#efeff0','#339cff']},
  ocean:{Light:['#195da0','#f6faff','#1e3146','#005db8'],Dark:['#86caff','#111d2c','#e4edf7','#66bcff']},
  parchment:{Light:['#86431e','#fff9ec','#392f22','#905013'],Dark:['#e6bf89','#27221d','#f4ecdc','#edbf71']},
};
const paletteFields = ['accent','background','foreground','linkColor'];
const palette = (key,mode) => Object.fromEntries(paletteFields.map((field,i)=>[field+mode,presets[key][mode][i]]));
const palettes = Object.fromEntries(Object.keys(presets).map(key=>[key,{...palette(key,'Light'),...palette(key,'Dark')}]));
const fontStyles = ['regular','medium','italic'];
const types = {
  fontStyle:fontStyles,bodyStyle:fontStyles,codeStyle:fontStyles,
  fontPreset:['modern','classic','serif','custom'],fontFamily:'family',fontSize:[8,18,2],
  bodyPreset:['inherit','modern','serif','custom'],bodyFamily:'family',bodySize:[10,36,1],
  codePreset:['system','custom'],codeFamily:'family',codeSize:[8,32,1],
  letterSpacing:[-1,5,10],lineHeight:[1,3,20],
};
const typography = {fontPreset:'modern',fontFamily:'',fontSize:10.5,bodyPreset:'inherit',bodyFamily:'',bodySize:16,
  fontStyle:'regular',bodyStyle:'regular',codeStyle:'regular',
  codePreset:'system',codeFamily:'',codeSize:14,letterSpacing:0,lineHeight:1.5};
const night = source => Object.fromEntries(Object.entries(source).map(([key,value])=>[key+'Dark',value]));
const defaults = {...palettes.cognix,...typography,...night(typography),separateTypography:false,
  contrastLevel:45,fullWidth:false,translucentSidebar:false,pointerCursor:true};
const schema = {...types,...night(types),contrastLevel:[0,100,1],
  ...Object.fromEntries(Object.keys(palettes.cognix).map(key=>[key,'color']))};
const booleanFlags = {streamerMode:false,smartPunctuation:false,spellCheck:false,diffSigns:false};
const familyFields = new Set(Object.keys(schema).filter(key=>schema[key]==='family'));
const legacyFontSizes = {small:9.5,standard:10.5,large:12,'extra-large':13.5};
function normalize(key,raw) {
  if (!Object.hasOwn(defaults,key)) return;
  if (typeof defaults[key]==='boolean') return typeof raw==='boolean' ? raw : undefined;
  const type=schema[key];
  if (type==='color') return typeof raw==='string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : undefined;
  if (type==='family') return raw==='' ? '' : fontName(raw) || undefined;
  if (typeof type[0]==='string') return type.includes(raw) ? raw : undefined;
  if (typeof raw==='string' && (key==='fontSize' || key==='fontSizeDark')) {
    if (Object.hasOwn(legacyFontSizes,raw)) return legacyFontSizes[raw];
    if (!/^\d{1,2}(?:\.5)?$/.test(raw)) return;
    raw = Number(raw);
  }
  const [min,max,multiple] = type;
  if (Number.isFinite(raw) && raw>=min && raw<=max && Math.round(raw*multiple)/multiple===raw) return raw;
}
const fontZoom = size => (normalize('fontSize',size) ?? typography.fontSize) / typography.fontSize;

function read(stored) {
  const values = {...defaults};
  for (const key of Object.keys(defaults)) values[key] = normalize(key,stored[key]) ?? defaults[key];
  // Older profiles used the interface zoom for both chat and code.
  for (const key of ['bodySize','codeSize']) {
    if (!Object.hasOwn(stored,key)) values[key] = Math.round(defaults[key]*fontZoom(values.fontSize));
  }
  for (const key of Object.keys(types)) {
    if (!Object.hasOwn(stored,key+'Dark')) values[key+'Dark'] = values[key];
  }
  return values;
}
function windowFont(settings,dark) {
  const suffix = dark && settings.separateTypography ? 'Dark' : '';
  return Object.fromEntries(['fontPreset','fontSize','fontFamily'].map(key=>[key,settings[key+suffix]]));
}

module.exports = {defaults,booleanFlags,palettes,normalize,read,familyFields,fontZoom,windowFont,typographyKeys:Object.keys(typography)};
