// A clear button for the plugin's search and filter boxes. Obsidian hides the
// browser's own "x" on search inputs and draws one for its search boxes with a
// container and a button beside the input; this gives the plugin's boxes the
// same two elements, so Obsidian and themes style them like its own.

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
  const clear = wrap.createDiv({ cls: "search-input-clear-button", attr: { role: "button", tabindex: "0", "aria-label": "Clear" } });
  const run = () => {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  };
  clear.addEventListener("click", run);
  clear.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    run();
  });
  return wrap;
}
