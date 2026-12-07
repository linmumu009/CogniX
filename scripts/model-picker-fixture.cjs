'use strict';

async function enterAdvancedModelSettings(page, {keyboard = false} = {}) {
  const modal = page.locator('#modal[open]');
  // Earlier packaged baselines open the configuration form directly.
  if (await modal.getAttribute('data-surface') !== 'chat-model-picker') return;
  const models = modal.locator('.picker-row[data-open=models]');
  const advanced = modal.locator('.picker-advanced');
  if (keyboard) {
    await models.press('Enter');
    await modal.locator('.picker-search').press('ArrowUp');
    await page.keyboard.press('Tab');
    await advanced.and(page.locator(':focus')).press('Enter');
  } else {
    await models.click();
    await advanced.click();
  }
}

async function openAdvancedModelPicker(page) {
  await page.locator('#pickModel').click();
  await enterAdvancedModelSettings(page);
}

module.exports = {enterAdvancedModelSettings, openAdvancedModelPicker};
