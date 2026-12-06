'use strict';

async function revealSidebarActions(page) {
  if (!await page.locator('#sidebar').isVisible()) await page.locator('#toggleSidebar').click();
  const toggle = page.locator('#toggleSidebarTools');
  // Older packaged baselines display these actions without a disclosure.
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

module.exports = {revealSidebarActions};
