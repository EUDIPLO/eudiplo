import { test as base } from '@playwright/test';
import MCR from 'monocart-coverage-reports';
import { coverageEnabled, coverageOptions } from './coverage';

export { expect } from '@playwright/test';

// Specs import `test` from here so that every page's routes are removed after
// the test, and its JS coverage is recorded when E2E_COVERAGE=true. The report
// is written in coverage-global-setup.ts.
export const test = base.extend<{ pageCleanup: void }>({
  pageCleanup: [
    async ({ page }, use) => {
      if (coverageEnabled) {
        await page.coverage.startJSCoverage({ resetOnNavigation: false });
      }
      await use();
      // Playwright reports a `page.route` callback still running when the test
      // ends, for example in `route.fetch()`, as an error outside any test.
      // Errors of callbacks during the test have failed it by now.
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      if (coverageEnabled) {
        await MCR(coverageOptions).add(await page.coverage.stopJSCoverage());
      }
    },
    { auto: true },
  ],
});
