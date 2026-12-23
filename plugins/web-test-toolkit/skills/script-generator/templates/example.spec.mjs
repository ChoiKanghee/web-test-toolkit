// Template spec — copy to artifacts/<site>/tests/<area>.spec.mjs and fill in.
// Each test() maps to a TC-NNN in the matching artifacts/<site>/test-plan.md.
import { test, expect } from './fixtures.mjs'; // copied next to the specs, see fixtures.mjs

test.describe('<SITE> — <area>', () => {
  // TC-NNN — <name>
  // The title must start with the TC id and priority: report.mjs scores the run from it.
  test('TC-NNN [P1] <what it verifies>', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto('/'); // baseURL comes from playwright.config / BASE_URL

    // ... act: fill / click / press ...

    // ... assert: expect(...).toBeVisible() etc ...

    expect(errors, 'no uncaught page errors').toEqual([]);
  });
});
