// fixtures.mjs — copy once to artifacts/<site>/tests/fixtures.mjs; specs import { test, expect } from it.
// It notes, without failing the test, what went wrong on the page while a test ran: uncaught
// errors, console errors and 5xx answers. report.mjs lists them for passed tests under
// "Dấu hiệu lạ" in quality-gate.md, where the tester decides which ones are bugs.
import { test as base, expect } from '@playwright/test';

export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    const seen = new Set();
    page.on('pageerror', (error) => seen.add(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      // Chrome also logs every 5xx as "Failed to load resource"; the response line below says it better.
      if (message.type() === 'error' && !/status of 5\d\d/.test(message.text())) seen.add(`console: ${message.text()}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 500) seen.add(`HTTP ${response.status()} ${response.request().method()} ${response.url()}`);
    });
    await use(page);
    for (const description of seen) testInfo.annotations.push({ type: 'anomaly', description });
  },
});
export { expect };
