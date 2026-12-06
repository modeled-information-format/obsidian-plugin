// A clear button for the plugin's search and filter boxes. Obsidian hides the
// browser's own "x" on search inputs and draws one for its search boxes with a
// container and a button beside the input; this gives the plugin's boxes the
// same two elements, so Obsidian and themes style them like its own. The "x"
// itself is drawn by Obsidian's stylesheet for `search-input-clear-button`;
// like Obsidian's own, the button is clicked, not tabbed to.

/**
 * Put a clear button on a search or filter box. The box is wrapped where it
 * stands; clearing empties it, tells its listeners as typing would, and keeps
 * the focus in it. Returns the wrapper (the box itself when it stands nowhere yet).
 */
export function clearable(input: HTMLInputElement): HTMLElement {
  const parent = input.parentElement;
  if (!parent) return input;
  const wrap = parent.createDiv({ cls: "search-input-container mif-search" });
  parent.insertBefore(wrap, input);
  wrap.appendChild(input);
  const clear = wrap.createDiv({ cls: "search-input-clear-button", attr: { role: "button", "aria-label": "Clear" } });
  clear.addEventListener("click", () => {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  });
  return wrap;
}
