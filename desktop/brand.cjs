'use strict';

const path = require('node:path');

const defaultBrand = '01';
const brandPresets = [defaultBrand,'00','02','03'];

function brandIcon(preset = defaultBrand,dark = true) {
  const id = brandPresets.includes(preset) ? preset : defaultBrand;
  const filename = id === '00' ? 'app-icon.ico' : `app-icon-${dark ? 'dark' : 'light'}.ico`;
  return path.join(__dirname,'..','renderer','brand',id,filename);
}

function isDarkTheme(settings,nativeTheme) {
  return settings.theme === 'system' ? Boolean(nativeTheme?.shouldUseDarkColors) : settings.theme === 'dark';
}

module.exports = {defaultBrand,brandPresets,brandIcon,isDarkTheme};
