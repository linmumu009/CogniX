'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const {brandPresets,brandIcon,darkIcon,menuBarImage,appId} = require('./brand.cjs');
const {WindowsEntries} = require('./windows-entries.cjs');

test('icon appearance can follow the client or OS independently of the forced window theme',()=>{
  for (const dark of [true,false]) {
    const electron = {nativeTheme:{shouldUseDarkColors:dark,shouldUseDarkColorsForSystemIntegratedUI:!dark},
      systemPreferences:{getUserDefault:key=>{assert.equal(key,'AppleInterfaceStyle');return dark ? '' : 'Dark';}}};
    for (const platform of ['win32','darwin']) {
      const icon = (theme,iconTheme)=>darkIcon({theme,iconTheme},electron,platform);
      assert.equal(icon('system'),dark);
      assert.equal(icon('system','app'),dark);
      for (const theme of ['light','dark']) {
        assert.equal(icon(theme,'app'),theme==='dark');
        assert.equal(icon(theme,'system'),!dark);
        assert.equal(icon(theme,'light'),false);
        assert.equal(icon(theme,'dark'),true);
      }
    }
  }
});

test('each brand has two Windows icon groups, two Dock tiles and matching UI art',async()=>{
  for (const id of brandPresets) for (const dark of [true,false]) {
    const ico = brandIcon(id,dark,'win32');
    const png = brandIcon(id,dark,'darwin');
    const filename = 'app-icon-'+(dark?'dark':'light');
    assert.equal(path.basename(ico),filename+'.ico');
    assert.equal(path.basename(png),filename+'.png');
    const data = await fs.readFile(ico);
    assert.equal(data.readUInt16LE(2),1);
    assert.deepEqual(Array.from({length:data.readUInt16LE(4)},(_,i)=>data[6+i*16]||256),[16,24,32,48,64,128,256]);
    const image = await fs.readFile(png);
    assert.equal(image.readUInt32BE(16),1024);
    assert.equal(image.readUInt32BE(20),1024);
    for (const type of ['app-icon','mark','lockup'])
      await fs.access(path.join(path.dirname(png),type+'-'+(dark?'dark':'light')+'.svg'));
  }
  const dock = brandIcon('01',false,'darwin');
  const icns = await fs.readFile(path.join(path.dirname(dock),'app-icon.icns'));
  assert.equal(icns.toString('ascii',0,4),'icns');
  assert.equal(icns.readUInt32BE(4),icns.length);
  assert.ok(icns.includes(await fs.readFile(dock)));
});

test('Mac menu bar uses a dedicated template with standard and Retina representations',async()=>{
  const image = menuBarImage({createFromPath:file=>({file,setTemplateImage(value){this.template=value;}})});
  assert.equal(image.template,true);
  assert.equal(path.basename(image.file),'menuBarTemplate.png');
  for (const scale of [1,2]) {
    const png = await fs.readFile(image.file.replace('.png',scale===2?'@2x.png':'.png'));
    assert.equal(png.readUInt32BE(16),16*scale);
    assert.equal(png.readUInt32BE(20),16*scale);
    assert.equal(png[25],6); // RGBA
  }
});

test('only existing stock shortcuts owned by this profile and installation can be themed',async t=>{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-icons-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const programs = path.join(dir,'Programs'), desktop = path.join(dir,'Desktop');
  const target = path.join(dir,'CogniX.exe'), icon = brandIcon('03',false);
  const links = new Map(), edits = [];
  const shell = {
    readShortcutLink:file=>links.get(file),
    writeShortcutLink(file,op,patch) {edits.push({file,op,patch});Object.assign(links.get(file),patch);return true;},
  };
  const entries = new WindowsEntries({shell,executable:target,dataDirectory:dir,programs});
  const installed = path.join(programs,'CogniX','CogniX.lnk'), shortcut = path.join(desktop,'CogniX.lnk');
  const stock = {target,cwd:dir,args:'--cognix-start',appUserModelId:appId,icon:'',iconIndex:0};
  for (const file of [entries.shortcut,installed,shortcut]) {
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,'');
    links.set(file,file===entries.shortcut ? {...entries.options} : {...stock});
  }
  await entries.syncIcons(icon,{desktop,integrated:false});
  assert.deepEqual(edits.map(e=>e.file),[installed,shortcut]);
  await entries.syncIcons(icon,{desktop,integrated:true});
  assert.deepEqual(edits.map(e=>e.file),[installed,shortcut,entries.shortcut]);
  for (const edit of edits) {
    assert.equal(edit.op,'update');
    assert.deepEqual(edit.patch,{icon,iconIndex:0});
  }
  for (const patch of [{icon:'custom.ico'},{target:dir},{args:''},{appUserModelId:'Other'},{iconIndex:1},{cwd:programs}]) {
    links.set(shortcut,{...stock,...patch});
    await entries.syncIcons(icon,{desktop,integrated:true});
  }
  const isolated = new WindowsEntries({shell,executable:target,dataDirectory:dir,programs,profileDirectory:dir});
  await isolated.syncIcons(brandIcon(),{desktop,integrated:true});
  assert.equal(edits.length,3);
});
