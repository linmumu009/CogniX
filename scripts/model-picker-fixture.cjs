'use strict';

async function showChatModelList(page, {keyboard=false} = {}) {
  await page.locator('#modal[open] .harness-options').waitFor({state:'hidden'});
  const models = page.locator('#modal[open] .chat-model-picker[data-page=models]');
  if (!await models.isVisible()) {
    const overview = page.locator('#modal[open] .chat-model-picker[data-page=overview]');
    if (!await overview.isVisible()) await page.locator('#pickModel').press('Enter');
    const opener = overview.locator('[data-open=models]');
    if (keyboard) await opener.press('Enter');
    else await opener.click();
  }
  return models;
}

function chatModelOption(models, provider, model) {
  const option = models.locator(`[data-provider=${JSON.stringify(provider)}]` +
    (model === undefined ? '' : `[data-model=${JSON.stringify(model)}]`));
  return model === undefined ? option.first() : option;
}

async function chooseChatModel(page, provider, model) {
  await chatModelOption(await showChatModelList(page),provider,model).click();
}

async function manageChatModels(page) {
  await (await showChatModelList(page)).locator('.picker-provider-settings').click();
}

async function showManualModel(page) {
  await (await showChatModelList(page,{keyboard:true})).locator('.picker-manual-model').press('Enter');
}

async function showChatEfforts(page) {
  const modal = page.locator('#modal');
  if (!await modal.isVisible()) await page.locator('#pickModel').press('Enter');
  await modal.locator('[data-page=overview] [data-open=effort]:enabled').press('Enter');
  return modal.locator('[data-page=effort]');
}

module.exports = {showChatModelList,chatModelOption,chooseChatModel,manageChatModels,showManualModel,showChatEfforts};
