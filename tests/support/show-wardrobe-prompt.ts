/**
 * Pure prompt builder for the image-exchange scene's `show_wardrobe_images` turn.
 *
 * `show_wardrobe_images` reads the named item owner-scoped from Service by its `itemId`
 * alone, so the seeded showcase item is showable by the exact id this attempt created even
 * though no earlier turn's tool result carried it. The real model previously declined that id
 * as unknown to the session, so this one user message states that the item is already in the
 * wardrobe and the exact id is valid though not shown before, asks for exactly one call now
 * with only that itemId (no imageId), and forbids a lookup, delegation, confirmation or
 * substitute item. Tool selection remains model-owned and the deployed assertions still
 * require the real call, result, activity, signing, caption and layout. The builder is
 * Playwright-free so `scripts/show-wardrobe-prompt.test.mjs` can pin the full text offline.
 */
export interface ShowWardrobeImagePromptItem {
  readonly id: string;
  readonly name: string;
}

export function showWardrobeImagePrompt(item: ShowWardrobeImagePromptItem): string {
  return `Please call show_wardrobe_images exactly once now with items [{"itemId":"${item.id}"}] to show me the picture of my ${item.name} wardrobe item. This item is already in my wardrobe and that exact itemId is valid, even though this item has not been shown in our conversation before; pass only the itemId (no imageId) because show_wardrobe_images reads it from my wardrobe. Do not look it up or delegate first, do not ask me to confirm, and do not substitute any other item (including the one you just added).`;
}
