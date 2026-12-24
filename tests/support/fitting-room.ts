import { expect, type Page } from '@playwright/test';
import { readServiceJson, serviceResponseMatcher } from './service-json-response.mjs';

/** One room as the `GET /fitting-rooms` summary that opened it reports the room. */
export interface FittingRoomSummary {
  id: string;
  name: string;
  isDefault: boolean;
  itemCount: number;
}

/** A Service response predicate scoped to one origin, for one method and path. */
export type ServiceJson = (criteria: { method: string; path?: string }) => ReturnType<typeof serviceResponseMatcher>;

/** The delivered Fitting Room detail's five numbered steps, in document order. */
export const FITTING_ROOM_DETAIL_STEPS = [
  { label: 'Step 1', heading: 'Wardrobe' },
  { label: 'Step 2', heading: 'To try on' },
  { label: 'Step 3', heading: 'Choose a base photo' },
  { label: 'Step 4', heading: 'Compose your outfit' },
  { label: 'Step 5', heading: 'Your try-on result' },
] as const;

/**
 * Open the delivered two-layer Fitting Room and return the room it was opened for.
 *
 * `/fitting-room` is the Fitting Rooms landing: it has no staged pieces and no step heading.
 * The target room is chosen through the landing's official single-select room switcher, and
 * only `Start try-on` opens the desktop Fitting Room detail at `/fitting-room/wizard`. The
 * detail leads with the selected room's name as its page `h1` (`Fitting Room` is its context
 * label), then shows the original five numbered steps in order: `Wardrobe`, `To try on`,
 * `Choose a base photo`, `Compose your outfit`, `Your try-on result`. `Add from Outfit` is a
 * control in Step 1's `Wardrobe` region.
 *
 * `GET /fitting-rooms` is the creating read: a caller with no room is given one in that same
 * response, so entering the landing creates no room and this helper sends no
 * `POST /fitting-rooms`.
 */
export async function openFittingRoomDetail(page: Page, serviceJson: ServiceJson): Promise<FittingRoomSummary> {
  const roomsResponse = page.waitForResponse(serviceJson({ method: 'GET', path: '/fitting-rooms' }));
  await page.goto('/fitting-room');

  // The landing's own heading. The detail's heading is the room name, asserted after Start.
  await expect(page.getByRole('heading', { name: 'Fitting Rooms', level: 1, exact: true })).toBeVisible();

  const response = await roomsResponse;
  expect(response.status()).toBe(200);
  const { fittingRooms } = await readServiceJson<{ fittingRooms: FittingRoomSummary[] }>(response);
  expect(fittingRooms.length).toBeGreaterThanOrEqual(1);
  const [opened] = fittingRooms;

  // Choose the target room through the room switcher the landing exposes.
  const switcher = page.getByRole('combobox', { name: `Fitting room: ${opened.name}`, exact: true });
  await expect(switcher).toBeVisible();
  await switcher.click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  await listbox.getByRole('option', { name: opened.name, exact: true }).click();
  await expect(listbox).toBeHidden();

  const startTryOn = page.getByRole('button', { name: 'Start try-on', exact: true });
  await expect(startTryOn).toBeEnabled();
  await startTryOn.click();
  await expect(page).toHaveURL((url) => url.pathname === '/fitting-room/wizard');

  // The room-name-first detail: the context label says Fitting Room, the h1 is the room.
  await expect(page.getByTestId('detail-context-label')).toHaveText('Fitting Room');
  await expect(page.getByRole('heading', { name: opened.name, level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Back to Fitting Rooms', exact: true })).toBeVisible();

  // All five original steps, in document order, with each number attached to its own heading.
  const stepLabels = page.getByTestId('step-label');
  await expect(stepLabels).toHaveText(FITTING_ROOM_DETAIL_STEPS.map((step) => step.label));
  const stepHeadings = await stepLabels.evaluateAll((labels) => labels.map((label) => {
    const scope = label.closest('section') ?? label.parentElement;
    return scope?.querySelector('h2')?.textContent?.trim() ?? null;
  }));
  expect(stepHeadings).toEqual(FITTING_ROOM_DETAIL_STEPS.map((step) => step.heading));
  for (const { heading } of FITTING_ROOM_DETAIL_STEPS) {
    await expect(page.getByRole('heading', { name: heading, level: 2, exact: true })).toBeVisible();
  }

  // Add from Outfit is a Step-1 Wardrobe control, and the two existing working regions remain.
  const wardrobe = page.getByRole('region', { name: 'Wardrobe' });
  await expect(wardrobe.getByRole('heading', { name: 'Wardrobe', level: 2, exact: true })).toBeVisible();
  await expect(wardrobe.getByRole('button', { name: 'Add from Outfit', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'To try on' }).getByRole('heading', { name: 'To try on', level: 2, exact: true }))
    .toBeVisible();

  return opened;
}
