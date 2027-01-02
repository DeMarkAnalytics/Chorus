/**
 * The tag of a type, such as the type of a document or of a reference: gray, with square corners
 * (radius 4), no outline and the icon of the type. It has no color of its own, because a color
 * always names a state, and a state is a round pill with an outline.
 *
 * The corner class is `rounded-sm`. The theme in `globals.css` sets its own `--radius`, so the bare
 * class `rounded` is 8 px here, not the 4 px of the CSS library's own scale.
 */
export const TYPE_TAG = "rounded-sm bg-secondary text-muted-foreground";
