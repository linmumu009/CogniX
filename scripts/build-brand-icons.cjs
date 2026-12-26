'use strict';

// Maintenance only. npm install --prefix build/brand-tools --no-package-lock @resvg/resvg-js@2.6.2
// Then run node scripts/build-brand-icons.cjs. The desktop app ships the compiled files.
const fs = require('node:fs');
const path = require('node:path');
const {Resvg} = require('../build/brand-tools/node_modules/@resvg/resvg-js');
const {brandPresets,defaultBrand} = require('../desktop/brand.cjs');
const root = path.join(__dirname,'..','renderer','brand');
const svg = name => fs.readFileSync(path.join(root,name+'.svg'),'utf8');
const save = (name,bytes) => fs.writeFileSync(path.join(root,name),bytes);
const render = (source,width) => new Resvg(source,{fitTo:{mode:'width',value:width}}).render();

// All four marks share one silhouette. Keep only the solid paths, without the overlap shadow.
const mark = svg(defaultBrand+'/mark-light');
const paths = [...mark.matchAll(/<path d="([^"]+)" fill="([^"]+)"/g)]
  .filter(([, ,fill]) => !fill.includes('shade')).map(([,d])=>'<path d="'+d+'"/>');
if (paths.length !== 3) throw new Error('Check the menu bar silhouette against the source mark');
const template = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="83 77 467 467">'+paths.join('')+'</svg>';
for (const scale of [1,2])
  save('menuBarTemplate'+(scale===2?'@2x':'')+'.png',render(template,16*scale).asPng());

// Centre an 824-unit tile on a 1024-unit canvas for both the live Dock and the bundle icon.
function dockSource(source) {
  const [,side] = source.match(/viewBox="0 0 (\d+) \d+"/);
  const margin = Number(side)*100/824;
  return source.replace(/viewBox="[^"]+"/,'viewBox="'+[-margin,-margin,+side+2*margin,+side+2*margin].join(' ')+'"');
}
function block(type,data) {
  const header = Buffer.alloc(8);
  header.write(type);header.writeUInt32BE(data.length+8,4);
  return Buffer.concat([header,data]);
}
function icns(source) {
  const sizes = {icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024,ic11:32,ic12:64,ic13:256,ic14:512};
  const entries = Object.entries(sizes).map(([type,size])=>block(type,render(source,size).asPng()));
  const toc = block('TOC ',Buffer.concat(entries.map(data=>data.subarray(0,8))));
  return block('icns',Buffer.concat([toc,...entries]));
}

// Match the existing Windows icons: BGRA bitmaps and AND masks below 256 px, then PNG.
function bitmap(image) {
  const size = image.width, pixels = image.pixels, stride = Math.ceil(size/32)*4;
  const mask = 40+size*size*4;
  const data = Buffer.alloc(mask+stride*size);
  data.writeUInt32LE(40);data.writeUInt32LE(size,4);data.writeUInt32LE(2*size,8);
  data.writeUInt16LE(1,12);data.writeUInt16LE(32,14);
  for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
    const i = ((size-y-1)*size+x)*4, j = 40+(y*size+x)*4;
    data[j] = pixels[i+2];data[j+1] = pixels[i+1];data[j+2] = pixels[i];data[j+3] = pixels[i+3];
    if (!pixels[i+3]) data[mask+y*stride+(x>>3)] |= 128>>(x%8);
  }
  return data;
}
function ico(source) {
  const sizes = [16,24,32,48,64,128,256];
  const header = Buffer.alloc(6+sizes.length*16);
  header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);
  let offset = header.length;
  const images = sizes.map((size,index)=>{
    const image = render(source,size), entry = 6+index*16;
    const bytes = size===256 ? image.asPng() : bitmap(image);
    header[entry] = header[entry+1] = size%256;
    header.writeUInt16LE(1,entry+4);header.writeUInt16LE(32,entry+6);
    header.writeUInt32LE(bytes.length,entry+8);header.writeUInt32LE(offset,entry+12);
    offset += bytes.length;
    return bytes;
  });
  return Buffer.concat([header,...images]);
}
for (const id of brandPresets) for (const mode of ['light','dark']) {
  const base = id+'/app-icon-'+mode;
  const source = svg(base), dock = dockSource(source);
  save(base+'.png',render(dock,1024).asPng());
  if (id===defaultBrand && mode==='light') save(id+'/app-icon.icns',icns(dock));
  if (id==='00' && mode==='light') save(base+'.ico',ico(source));
}
