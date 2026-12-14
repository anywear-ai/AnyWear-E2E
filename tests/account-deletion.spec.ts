import { expect, login, test } from './support/fixtures.js';
import { requireEnvironment } from './support/account.js';
import { declareNoBusinessCleanup } from './support/attempt-cleanup-registry.js';
import { CLIENT_VERSION_HEADERS } from './support/client-version.js';
import { serviceOriginOf } from './support/service-json-response.mjs';

/**
 * The self-service account deletion path (#27).
 *
 * The signed-in person reaches the Settings hub from the official Sidebar's `Account settings`
 * entry, opens the account information page, deletes the account through the destructive
 * confirmation dialog, and the session that issued the deletion is spent: the Client
 * lands on `/login` and the old bearer token no longer authorizes `GET /users/me`, which
 * answers 404 because the `users` row is gone.
 *
 * It is the only deployed scenario that observes the removal path, and neither end can be
 * replaced by a mock: it binds the deployed Client's hub, dialog and session end to the
 * deployed Service's `DELETE /users/me`, the transaction behind it and the real Cognito
 * `DeleteUser` call that retires the identity that issued the token.
 *
 * Cleanup contract: the attempt creates no business resource — it removes the account it
 * was provisioned with, and every other attempt-owned resource is the identity the
 * worker-lease fixture already owns. It therefore declares `declareNoBusinessCleanup`, and
 * the fixture takes the captured email and subject through the reviewed captured-identity
 * path, which returns without deleting when `AdminGetUser` answers `UserNotFoundException`
 * — the success case here, because the Service already deleted the identity — then reads
 * the absence back and releases the pool address. No second cleanup path is added: an
 * already-deleted account is disposed of by the same teardown every other deployed
 * scenario uses.
 */
test.describe('Self-service account deletion @regression @full-stack', () => {
  test('deletes the signed-in account and leaves the old session unauthorized', async ({ page, workerAccount }, testInfo) => {
    declareNoBusinessCleanup(testInfo, {
      teardownResult: 'passed',
      reason: 'the attempt deletes its own account and creates no business resource',
    });
    // The attempt's account owns no image row, so the delete commits no `user_delete` manifest,
    // drains nothing and deletes the Cognito identity; the bound covers that round trip, not a latency SLA.
    test.setTimeout(120_000);

    const serviceUrl = requireEnvironment('E2E_SERVICE_URL');
    const serviceOrigin = serviceOriginOf(serviceUrl);

    // The attempt's bearer token is read from the request the real Client sends, never
    // from persisted storage. The read-back below reuses exactly the session this
    // deletion is expected to end.
    const signedInProfile = page.waitForRequest((request) => (
      request.method() === 'GET'
      && new URL(request.url()).pathname === '/users/me'
      && request.headers().authorization !== undefined
    ));
    await login(page, workerAccount);
    const authorization = (await signedInProfile).headers().authorization;
    if (!authorization) throw new Error('Sign-in did not capture the bearer session the deletion ends');

    // The official shadcn Sidebar's footer carries the shell's account entry. It is named
    // `Account settings` because the primary navigation already links `/settings` as
    // `Settings`, so a bare `Settings` name would be ambiguous. The hub's own
    // `Account information` entry is what opens the account page.
    await page.getByRole('link', { name: 'Account settings', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/settings');
    // The hub entry's accessible name is the title span plus the description span,
    // so this locator deliberately matches the title inside that concatenation
    // instead of pinning the whole name.
    await page.getByRole('link', { name: /Account information/ }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/settings/account');
    await expect(page.getByRole('heading', { name: 'Account information', exact: true })).toBeVisible();

    // The destructive trigger opens the confirmation dialog; nothing is sent until its
    // own confirm control is pressed.
    await page.getByRole('button', { name: 'Delete account', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete account', exact: true });
    await expect(dialog).toBeVisible();
    const confirmation = dialog.getByRole('textbox', { name: 'Type DELETE to confirm', exact: true });
    const confirm = dialog.getByRole('button', { name: 'Delete account permanently', exact: true });

    // The confirmation is armed only by the exact word: an empty field and a partial
    // value both keep it disabled.
    await expect(confirm).toBeDisabled();
    await confirmation.fill('DELET');
    await expect(confirm).toBeDisabled();
    await confirmation.fill('DELETE');
    await expect(confirm).toBeEnabled();

    // A 204 carries no body, so the JSON-scoped matcher the other scenarios use cannot
    // observe this answer; the predicate still scopes the Service origin so the Client
    // SPA's own document fallback can never satisfy it.
    const deletion = page.waitForResponse((response) => (
      response.request().method() === 'DELETE'
      && new URL(response.url()).origin === serviceOrigin
      && new URL(response.url()).pathname === '/users/me'
    ), { timeout: 60_000 });
    await confirm.click();
    const deletionResponse = await deletion;
    expect(deletionResponse.status(), 'a confirmed deletion must answer 204').toBe(204);

    // The Client ends the session locally and lands on the login page; it does not call
    // `signOut()` on an identity the Service has already deleted.
    await expect(page).toHaveURL((url) => url.pathname === '/login');
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();

    // The old session is spent: the same bearer token now reads a row that no longer
    // exists. The request presents the committed Client floor exactly as every other
    // direct Service request in the deployed suite does.
    const profileAfterDeletion = await page.request.get(`${serviceUrl}/users/me`, {
      headers: { ...CLIENT_VERSION_HEADERS, Authorization: authorization },
    });
    const profileStatus = profileAfterDeletion.status();
    await testInfo.attach('account-deletion-evidence', {
      body: JSON.stringify({
        delete: { status: deletionResponse.status() },
        profileAfterDeletion: { status: profileStatus },
      }, null, 2),
      contentType: 'application/json',
    });
    expect(profileStatus, 'the deleted session must read no profile').toBe(404);
  });
});
