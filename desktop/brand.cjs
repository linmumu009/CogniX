'use strict';

const path = require('node:path');

const defaultBrand = '01';
const brandPresets = [defaultBrand,'00','02','03'];
// Explorer can retain the Electron icon for the original taskbar group.
const legacyAppId = 'CogniX.Desktop';
const appId = 'CogniX.Workspace';

function brandIcon(preset = defaultBrand,dark = true,platform = process.platform) {
  const id = brandPresets.includes(preset) ? preset : defaultBrand;
  const extension = platform === 'darwin' ? '.png' : '.ico';
  const filename = `app-icon-${dark ? 'dark' : 'light'}` + extension;
  return path.join(__dirname,'..','renderer','brand',id,filename);
}

function isDarkTheme(settings,nativeTheme) {
  return settings.theme === 'system' ? Boolean(nativeTheme?.shouldUseDarkColors) : settings.theme === 'dark';
}

function darkIcon(settings,{nativeTheme,systemPreferences},platform = process.platform) {
  if (settings.iconTheme === 'system') {
    // macOS reports the forced app theme through both nativeTheme getters.
    if (platform === 'darwin' && systemPreferences?.getUserDefault)
      return systemPreferences.getUserDefault('AppleInterfaceStyle','string') === 'Dark';
    return Boolean(nativeTheme?.shouldUseDarkColorsForSystemIntegratedUI ?? nativeTheme?.shouldUseDarkColors);
  }
  if (settings.iconTheme === 'light' || settings.iconTheme === 'dark') return settings.iconTheme === 'dark';
  return isDarkTheme(settings,nativeTheme);
}

function menuBarImage(nativeImage) {
  const image = nativeImage.createFromPath(path.join(__dirname,'..','renderer','brand','menuBarTemplate.png'));
  image.setTemplateImage(true);
  return image;
}

function setWindowBrand(win,icon,app) {
  if (process.platform === 'darwin') return;
  win.setIcon(icon);
  if (process.platform !== 'win32') return;
  const profile = app.commandLine.getSwitchValue('user-data-dir');
  const args = [process.execPath];
  if (process.defaultApp) args.push(app.getAppPath());
  if (profile) args.push('--user-data-dir='+path.resolve(profile));
  args.push('--cognix-start');
  // Quote each argument independently for Windows, including trailing backslashes.
  const relaunchCommand = args.map(arg => '"'+arg.replace(/(\\*)"/g,'$1$1\\"').replace(/\\+$/g,'$&$&')+'"').join(' ');
  win.setAppDetails({appId,appIconPath:icon,appIconIndex:0,relaunchCommand,relaunchDisplayName:'CogniX'});
}

module.exports = {defaultBrand,brandPresets,brandIcon,isDarkTheme,darkIcon,menuBarImage,appId,legacyAppId,setWindowBrand};
