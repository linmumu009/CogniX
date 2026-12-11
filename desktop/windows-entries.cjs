'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFile} = require('node:child_process');
const {brandIcon,appId,legacyAppId} = require('./brand.cjs');
const exec = require('node:util').promisify(execFile);
const toastClsid = '{34345735-3F9C-4D27-A003-35C24F72385B}';
const iconFile = brandIcon();

class WindowsEntries {
  constructor({shell, executable, dataDirectory, programs, profileDirectory='', registryRoot='Software\\Classes'}) {
    this.shell = shell;
    this.executable = executable;
    this.shortcut = programs ? path.join(programs,'CogniX.lnk') : null;
    this.registryRoot = registryRoot;
    this.profileDirectory = profileDirectory ? path.resolve(profileDirectory) : '';
    if (this.profileDirectory.includes('"')) throw new Error('用户数据目录无效。');
    const profileArg = this.profileDirectory ? '"--user-data-dir='+this.profileDirectory.replace(/\\+$/,s=>s+s)+'" ' : '';
    this.owner = createHash('sha256').update(path.resolve(dataDirectory).toLowerCase()).digest('hex').slice(0,32);
    this.options = {target:executable, cwd:path.dirname(executable), args:profileArg+'--cognix-start',
      description:'CogniX 桌面对话工作台', icon:iconFile, iconIndex:0, appUserModelId:appId, toastActivatorClsid:toastClsid};
  }
  async registry(mode,previous) {
    const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    try {
      const result = await exec(ps,['-NoProfile','-NoLogo','-NonInteractive','-ExecutionPolicy','Bypass','-File',
        path.join(__dirname,'windows-entries.ps1'),'-Mode',mode,'-RegistryRoot',this.registryRoot,
        '-Executable',this.executable,'-Owner',this.owner,'-IconPath',iconFile,
        ...(previous ? ['-PreviousExecutable',previous.target,'-PreviousIcon',previous.icon] : []),
        ...(this.profileDirectory ? ['-ProfileDirectory',this.profileDirectory] : [])],{
        windowsHide:true,timeout:12000,env:{...process.env,COGNIX_DIR_LABEL:'使用 CogniX 打开'},
      });
      return result.stdout.trim();
    } catch (error) {
      if (/another application/.test(error.stderr || '')) throw new Error('检测到其他应用的同名系统入口，已保留现有设置。');
      throw new Error('未能更新 Windows 当前用户的系统入口，请检查注册表权限。');
    }
  }
  async previous() {
    if (!this.shortcut) {
      // Windows permits redirecting the user's Start Menu away from AppData.
      const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
      const {stdout} = await exec(ps,['-NoProfile','-NonInteractive','-Command',
        "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath('Programs')"],
        {windowsHide:true,timeout:10000});
      const programs = stdout.trim();
      if (!path.isAbsolute(programs)) throw new Error('未能定位当前用户的开始菜单。');
      this.shortcut = path.join(programs,'CogniX.lnk');
    }
    try { await fs.access(this.shortcut); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try { return this.shell.readShortcutLink(this.shortcut); }
    catch { return {}; }
  }
  owned(link) {
    return [appId,legacyAppId].includes(link?.appUserModelId) && link.args === this.options.args &&
      link.description === this.options.description;
  }
  async installed() {
    const prev = await this.previous();
    return this.owned(prev) && prev.appUserModelId === appId &&
      path.resolve(prev.target).toLowerCase() === this.executable.toLowerCase() &&
      await this.registry('Inspect') === 'ready';
  }
  async reconnect() {
    const prev = await this.previous();
    if (!this.owned(prev) || !path.isAbsolute(prev.target)) return false;
    if (prev.target.toLowerCase() === this.executable.toLowerCase())
      return prev.appUserModelId === appId && await this.registry('Inspect') === 'ready';
    // Only relocate a complete shortcut and all three registrations that
    // still agree on the same previous executable, icon and profile.
    if (!prev.icon || path.dirname(prev.target).toLowerCase() !== prev.cwd?.toLowerCase() ||
        prev.iconIndex !== 0 || prev.toastActivatorClsid?.toLowerCase() !== toastClsid.toLowerCase() ||
        await this.registry('Inspect',prev) !== 'previous') return false;
    const original = await fs.readFile(this.shortcut);
    if (!this.shell.writeShortcutLink(this.shortcut,'replace',this.options)) return false;
    try {await this.registry('Relocate',prev);}
    catch (error) {await fs.writeFile(this.shortcut,original); throw error;}
    return true;
  }
  async set(enabled) {
    const prev = await this.previous();
    if (enabled) {
      if (prev && !this.owned(prev)) throw new Error('开始菜单已有同名快捷方式，请移动或重命名后重试。');
      await fs.mkdir(path.dirname(this.shortcut),{recursive:true});
      if (!this.shell.writeShortcutLink(this.shortcut,prev ? 'replace':'create',this.options)) throw new Error('未能写入开始菜单快捷方式。');
      try { await this.registry('Install'); }
      catch (error) {
        if (prev) this.shell.writeShortcutLink(this.shortcut,'replace',prev);
        else if (this.owned(await this.previous())) await fs.unlink(this.shortcut);
        throw error;
      }
    } else {
      // A locked shortcut must leave the registry untouched. Restore the
      // original link bytes if a later registry change fails.
      let original;
      if (this.owned(prev)) {
        original = await fs.readFile(this.shortcut);
        await fs.unlink(this.shortcut);
      }
      try { await this.registry('Remove'); }
      catch (error) {
        if (original) await fs.writeFile(this.shortcut,original,{flag:'wx'});
        throw error;
      }
    }
  }
}

module.exports = {WindowsEntries,appId,iconFile};
