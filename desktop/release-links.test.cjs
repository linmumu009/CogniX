'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {version} = require('../package.json');

const releases = 'https://github.com/linmumu009/CogniX/releases';
const downloads = [
  ['win-x64-setup.exe', /Windows x64.*(?:安装版|installer)/i],
  ['win-x64.zip', /Windows.*ZIP/i],
  ['macos-arm64.dmg', /Apple.*DMG/i],
  ['macos-x64.dmg', /Intel.*DMG/i],
];

for (const file of ['README.md', 'README.en.md']) {
  test(file + ' links to the four installers for the packaged version', () => {
    const markdown = readFileSync(join(__dirname, '..', file), 'utf8');
    const links = [...markdown.matchAll(/\[([^\]\n]+)\]\(([^)\n]+)\)/g)];
    const assets = links.filter(([, , url]) => url.startsWith(releases + '/download/'));
    assert.equal(assets.length, downloads.length);
    for (const [suffix, platform] of downloads) {
      const expected = releases + '/download/v' + version + '/CogniX-' + version + '-' + suffix;
      const link = assets.find(([, , url]) => url === expected);
      assert.ok(link, 'Missing download ' + expected);
      assert.match(link[1], platform);
      assert.ok(link[1].split(/\s+/).includes(version), 'Missing visible version on ' + suffix);
    }
    assert.ok(links.some(([, , url]) => url === releases + '/tag/v' + version));
    assert.ok(links.some(([, , url]) => url === releases + '/latest'));
  });
}
