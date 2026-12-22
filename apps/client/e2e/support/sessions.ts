import { expect, type Page } from '@playwright/test';

/**
 * Search the session list for `text` and wait for the filtered result. The unfiltered list can
 * already show the session, and loading the filtered one clears the selection and updates the
 * URL, which would undo clicks made before it.
 */
export async function searchSessions(page: Page, text: string): Promise<void> {
  const filtered = page.waitForResponse(
    (response) => new URL(response.url()).searchParams.get('q') === text
  );
  await page.getByRole('searchbox', { name: /Search sessions/ }).fill(text);
  await filtered;
  await expect(page.getByLabel('Loading sessions')).toBeHidden();
}
