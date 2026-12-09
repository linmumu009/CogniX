'use strict';

const assert = require('node:assert/strict');
const {showManualModel} = require('./model-picker-fixture.cjs');

// Run through verify-composer-reasoning.cjs --compact-picker with an isolated
// profile, two saved providers, a real Electron window, and a local Responses API.
module.exports = async function verifyChatModelPicker({page, openPicker, shot, resize, send, model, expect, cli}) {
  const modal = page.locator('#modal');
  const overview = modal.locator('[data-page="overview"]');
  const models = modal.locator('[data-page="models"]');
  const effort = modal.locator('[data-page="effort"]');
  const effortRow = overview.locator('[data-open="effort"]');
  const modelRow = overview.locator('[data-open="models"]');
  const search = models.locator('.picker-search');
  const manage = models.getByRole('button',{name:/^管理模型$|^Manage models$/});
  const modelOption = (provider,id) => models.locator(`[data-provider="${provider}"][data-model="${id}"]`);
  const three = ['low','medium','high'];
  const four = [...three,'xhigh'];

  async function showOverview() {
    if (!await modal.isVisible()) await openPicker();
    await expect(overview).toBeVisible();
  }
  async function selectModel(provider,id) {
    await showOverview();
    await modelRow.click();
    await modelOption(provider,id).click();
    await showOverview();
  }
  async function checkEfforts(expected, checked) {
    await effortRow.click();
    const options = effort.locator('[data-effort]');
    await expect(options).toHaveCount(1 + expected.length);
    assert.deepEqual(await options.evaluateAll(items => items.map(item => item.dataset.effort)),['',...expected]);
    await expect(effort.locator('[aria-pressed="true"]')).toHaveAttribute('data-effort',checked);
  }
  async function closePicker() {
    if (await effort.isVisible() || await models.isVisible()) await page.keyboard.press('Escape');
    if (await modal.isVisible()) await page.keyboard.press('Escape');
    await expect(page.locator('#pickModel')).toBeFocused();
  }
  // Startup detects the installed CLI asynchronously. The composer itself must show its default before opening the menu.
  await expect(page.locator('#currentEffort')).toHaveText('中',{timeout:45000});
  await showOverview();
  await expect(overview.locator('[data-open]')).toHaveCount(2);
  await expect(modelRow).toContainText('Atlas');
  await expect(effortRow).toBeVisible();
  await expect(effortRow).toBeEnabled();
  await shot('overview-light');
  await modelRow.click();
  await expect(search).toBeFocused();
  await expect(modelOption('reasoning-a',model)).toHaveAttribute('aria-pressed','true');
  await expect(modelOption('reasoning-b',model)).not.toHaveAttribute('aria-pressed','true');
  await shot('suppliers');
  await search.fill('实验网关');
  await expect(modelOption('reasoning-a',model)).toHaveCount(0);
  await expect(modelOption('reasoning-b',model)).toBeVisible();
  await search.fill('ATLAS LONG');
  await expect(modelOption('reasoning-b','atlas-long')).toBeVisible();
  await expect(modelOption('reasoning-a',model)).toHaveCount(0);
  await search.fill(model);
  await expect(modelOption('reasoning-a',model)).toBeVisible();
  await expect(modelOption('reasoning-b',model)).toBeVisible();
  await shot('same-id');
  await page.keyboard.press('Escape');
  await expect(modelRow).toBeFocused();
  await modelRow.press('ArrowRight');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue(model);
  await search.fill('cli');
  await models.locator('.picker-manual-model').press('Enter');
  await expect(modal.locator('#modelInput')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(models.locator('.picker-manual-model')).toBeFocused();
  await expect(search).toHaveValue('cli');
  await closePicker();
  await page.locator('#prompt').fill('切换设置时保留这条草稿');
  await showOverview();
  await modelRow.press('Enter');
  await expect(models.locator('.picker-provider-settings,.picker-advanced')).toHaveCount(1);
  await search.fill('atlas');
  const list=models.locator('.picker-options');
  const scroll=await list.evaluate(node => {node.scrollTop=node.scrollHeight;return node.scrollTop;});
  assert.ok(scroll>0,'Fixture provider should make the model list scroll');
  await shot('single-manage-models-zh');
  await manage.press('Enter');
  await expect(modal).toHaveAttribute('data-surface','settings');
  await expect(modal.locator('.connection-nav-item[data-id=reasoning-a]')).toHaveAttribute('aria-current','true');
  await shot('manage-current-provider-zh');
  await modal.locator('.settings-back').press('Enter');
  await expect(search).toHaveValue('atlas');
  await expect(manage).toBeFocused();
  await expect.poll(() => list.evaluate(node=>node.scrollTop)).toBe(scroll);
  await closePicker();
  await expect(page.locator('#prompt')).toHaveValue('切换设置时保留这条草稿');

  await showManualModel(page);
  const entry=modal.locator('#modelInput');
  await expect(entry).toBeFocused();
  await entry.fill('invalid id');
  assert.equal(await entry.evaluate(node=>node.validity.patternMismatch),true);
  await entry.fill('local/vendor-model');
  await expect(modal.locator('.model-effort-status')).toHaveText('模型未声明可用档位',{timeout:45000});
  await shot('manual-cli-zh');
  await entry.press('Enter');
  await expect(page.locator('#currentModelName')).toHaveText('local/vendor-model');
  await expect(page.locator('#prompt')).toHaveValue('切换设置时保留这条草稿');
  await selectModel('reasoning-a',model);

  await showOverview();
  await checkEfforts(three,'medium');
  await shot('three-levels');
  await effort.locator('[data-effort="high"]').click();
  await selectModel('reasoning-b',model);
  await checkEfforts(three,'medium');
  await expect(effort.locator('.picker-effort-context')).toContainText('实验网关');
  await shot('four-levels');
  await effort.locator('.picker-original-efforts').click();
  await page.keyboard.press('Escape');
  await expect(effort.locator('.picker-original-efforts')).toBeFocused();
  await effort.locator('.picker-original-efforts').press('Enter');
  await modal.locator('[data-page=raw-effort] [data-effort=minimal]').press('Enter');
  await selectModel('reasoning-b','atlas-long');
  await expect(page.locator('#currentProvider')).toBeHidden();
  await expect(page.locator('#pickModel')).toHaveAttribute('title',/实验网关.*Atlas Long/);
  await shot('unique-model-trigger');
  await checkEfforts(four,'medium');
  await shot('five-levels');
  await closePicker();

  await selectModel('reasoning-a','unknown-7-9000');
  await expect(effortRow).toHaveCount(0);
  await shot('undeclared');
  await closePicker();
  await selectModel('aliyun','qwen4-max');
  await checkEfforts(['none','low','high','xhigh'],'high');
  await shot('aliyun-qwen4-max-levels');
  await effort.locator('[data-effort="xhigh"]').click();
  await showOverview();
  await checkEfforts(['none','low','high','xhigh'],'xhigh');
  await closePicker();
  const max=cli==='0.173.0' ? ['max'] : [];
  for (const [id,tiers] of [['glm-5.4',['low','high',...max]],['deepseek-v4.1-flash-1017',['high',...max]]]) {
    await selectModel('aliyun',id);
    if (tiers.length>1) await checkEfforts(tiers,'high');
    else {await expect(effortRow).toBeDisabled();await expect(effortRow).toContainText('固定 · 高');}
    await shot('aliyun-'+id);
    await closePicker();
  }
  for (const id of ['stepfun/step-5','kimi/kimi-k3.1-pro']) {
    await selectModel('aliyun',id);
    await expect(effortRow).toBeDisabled();
    await expect(effortRow).toContainText('Chat Completions');
    await shot('aliyun-'+id.split('/').at(-1));
    await closePicker();
  }
  await page.evaluate(()=>window.cognix.desktop.update({language:'en',theme:'dark'}));
  await expect(page.locator('html')).toHaveAttribute('lang','en');
  await resize(385,610);
  await selectModel('reasoning-a',model);
  await modelRow.press('Enter');
  await expect(manage).toBeVisible();
  await shot('single-manage-models-narrow-dark');
  await page.keyboard.press('Escape');
  await checkEfforts(three,'medium');
  assert.ok(await modal.evaluate(node=>{
    const rect=node.getBoundingClientRect();
    return rect.left>=0 && rect.right<=innerWidth+1 && rect.top>=0 && rect.bottom<=innerHeight+1;
  }), 'Effort menu remains within the narrow window');
  await shot('narrow-dark');
  await effort.locator('[data-effort="high"]').press('Enter');
  if (await modal.isVisible()) await closePicker();
  const explicit=await send('Verify selected provider model and reasoning. Reply OK.');
  assert.deepEqual(explicit,{model,effort:'high'});
  await showOverview();
  await checkEfforts(three,'high');
  await effort.locator('[data-effort=""]').click();
  if (await modal.isVisible()) await closePicker();
  const state=await page.evaluate(async () => {await save(true);return window.cognix.loadState();});
  const chat=state.chats.find(row=>row.id === state.selected);
  assert.equal(chat.reasoningEffort,'');
  assert.equal(chat.providerId,'reasoning-a');
  const automatic=await send('Verify automatic medium on this provider. Reply OK.');
  assert.deepEqual(automatic,{model,effort:'medium'});
  await showOverview();
  await overview.getByRole('button',{name:'Set as default for new chats',exact:true}).press('Enter');
  await expect(overview.getByRole('button',{name:'Default for new chats',exact:true})).toHaveAttribute('aria-disabled','true');
  await closePicker();

  await resize(1240,820);
  if (!await page.locator('#newChat').isVisible()) await page.locator('#toggleSidebar').click();
  await page.locator('#newChat').click();
  await expect(page.locator('#currentProvider')).toContainText('开发网关');
  await expect(page.locator('#currentProvider')).toBeVisible();
  await shot('duplicate-model-trigger');
  await selectModel('reasoning-none',model);
  await expect(effortRow).toHaveCount(0);
  await closePicker();
  await expect(page.locator('#currentEffort')).toBeEmpty();
  const undeclared=await send('Verify there is no CogniX effort override. Reply OK.');
  assert.equal(undeclared.model,model);
  const unconfigured=await page.evaluate(async () => {
    await save(true);
    const snapshot=await window.cognix.loadState();
    const chat=snapshot.chats.find(row=>row.id===snapshot.selected);
    return {provider:chat.providerId,override:chat.messages.findLast(row=>row.role==='assistant').reasoningEffort ?? null};
  });
  assert.deepEqual(unconfigured,{provider:'reasoning-none',override:null});
  console.log('Verified grouped quick levels, fixed levels, and explicit high, automatic medium and undeclared effort in real CLI requests.');
  return {explicit,automatic,undeclared:{...unconfigured,...undeclared}};
};
