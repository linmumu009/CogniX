'use strict';

async function revealSidebarActions(page) {
  if (!await page.locator('#sidebar').isVisible()) await page.locator('#toggleSidebar').click();
  const toggle = page.locator('#toggleSidebarTools');
  // Older packaged baselines display these actions without a disclosure.
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

async function chooseChatPreset(page,scene,{keyboard=false} = {}) {
  const toggle = page.locator('#newChatPresets');
  if (!await toggle.count()) {
    const old = page.locator('#sceneNav [data-scene="'+scene+'"]');
    return keyboard ? old.press('Enter') : old.click();
  }
  if (!await page.locator('#sidebar').isVisible()) await page.locator('#toggleSidebar').click();
  const option = page.locator('#newChatPreset-'+scene);
  if (keyboard) {
    await toggle.press('ArrowDown');
    await option.press('Enter');
  } else {
    await toggle.click();
    await option.click();
  }
}

module.exports = {revealSidebarActions,chooseChatPreset};
