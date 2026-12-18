/**
 * Expectation helpers for the Service's nullable auto-tag item name.
 *
 * `WearableItemSchema.name` is `z.string().nullable()`: auto-tagging stores `name || null`
 * while still marking the item `ready`, so a ready item may legitimately have a null or
 * blank name. The Agent's `show_wardrobe_images` encodes a non-string name as `''` (a
 * string is passed through unchanged), and the Client image activity omits the `<figcaption>`
 * when the image name is `''` and otherwise renders the name text (the rendered snapshot
 * reads `figcaption.textContent.trim()`).
 *
 * These helpers keep the delegated scene's expectations tied to those two product contracts
 * without inventing a caption/label for the nullable path.
 */
export type WardrobeItemNameValue = string | null | undefined;

/** The root image descriptor name the Agent emits for the nullable item name. */
export function wardrobeImageName(name: WardrobeItemNameValue): string {
  return typeof name === 'string' ? name : '';
}

/** The rendered `figcaption` expectation (`RootReplyFigure.caption`) for that item name. */
export function wardrobeImageCaption(name: WardrobeItemNameValue): string | null {
  const imageName = wardrobeImageName(name);
  return imageName === '' ? null : imageName.trim();
}

/** The existing generic label: `name || category || 'wardrobe item'`. */
export function wardrobeItemLabel(
  name: WardrobeItemNameValue,
  category: string | null | undefined,
): string {
  return name || category || 'wardrobe item';
}
