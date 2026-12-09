import type { Locator, Page } from '@playwright/test';

export function composerButton(page: Page) {
  return page.getByRole('button', { name: /^Write something…?$/i });
}

export async function openNewEditor(page: Page) {
  await composerButton(page).click();
}

export async function closeEditor(page: Page) {
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/notes');
}

export async function expandNavigationSection(navigation: Locator, name: 'Folders' | 'Tags') {
  const toggle = navigation.getByRole('button', { name, exact: true });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

export async function isPhoneEditor(page: Page) {
  const editor = page.locator('.noted-focus').filter({ has: page.locator('.noted-focus-title') });
  return (await editor.getAttribute('data-mobile')) === 'true';
}

export async function showNoteTools(page: Page, section: 'Insert' | 'More' = 'Insert') {
  if (await isPhoneEditor(page)) {
    const sheet = page.locator('.noted-mobile-sheet');
    if (await page.getByRole('dialog', { name: section, exact: true }).isVisible()) return;
    if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Close sheet' }).click();
    await page.getByRole('button', { name: section, exact: true }).click();
    return;
  }
  const toggle = page.getByRole('button', { name: 'Tools', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

export async function showFormatting(page: Page) {
  if (await isPhoneEditor(page))
    await page.getByRole('button', { name: 'Format', exact: true }).click();
}

export async function showMoreActions(page: Page) {
  if (await isPhoneEditor(page)) await showNoteTools(page, 'More');
  await page.getByRole('button', { name: 'More note actions', exact: true }).click();
}
