// The page's view: all that is a page's own, its column, its panel and its dialogs, with its address and its state in
// its attributes (src/ui/shell.tsx). Going to another page puts that page's view in its place, while the rest of the
// page stays (app/navigate.js).

/** The view shown: the only one in the document, those kept for the way back being out of its reach. */
export const view = () => document.getElementById("view");
view().dataset.path = location.pathname;

/** The view `node` is in, shown or kept, or `null`. */
export const viewOf = (node) => node.closest(".view");

/** The address of the page whose view is `shown`, for a request that says where it comes from (`HX-Current-URL`). */
export const addressOf = (shown) => new URL(shown.dataset.path, location.href).href;
