// Makes the addresses on the board's own page clickable.
//
// The web server has no link entity and takes no custom HTML, so the addresses
// are published as text sensors and arrive as plain text. This turns that text
// into anchors after the page has rendered.
//
// It keys on the text being a URL, not on the structure of the frontend, so a
// change to the ESPHome web component does not break it. If it ever fails to
// find the text, the addresses simply stay as they were: text to copy. Nothing
// here can stop the page working, which is why every step sits in a try.
//
// Version 3 of the frontend draws into shadow roots, so the walk has to descend
// into them; querySelectorAll does not cross that boundary on its own.
(() => {
  const URL_PATTERN = /https?:\/\/[^\s<>"']+/;
  const DONE = 'data-linked';

  const linkifyNode = (node) => {
    const text = node.nodeValue;
    if (!text) return;
    const found = URL_PATTERN.exec(text);
    if (!found) return;

    const parent = node.parentNode;
    if (!parent || parent.closest === undefined) return;
    // Already inside a link, or already handled.
    if (parent.nodeName === 'A' || parent.hasAttribute(DONE)) return;

    const before = text.slice(0, found.index);
    const after = text.slice(found.index + found[0].length);
    const anchor = document.createElement('a');
    anchor.href = found[0];
    anchor.textContent = found[0];
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';

    parent.setAttribute(DONE, '');
    parent.replaceChild(anchor, node);
    if (before) parent.insertBefore(document.createTextNode(before), anchor);
    if (after) parent.insertBefore(document.createTextNode(after), anchor.nextSibling);
  };

  const walk = (root) => {
    if (!root) return;
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    // Collected first: replacing a node while the walker is on it loses the rest.
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
    for (const node of nodes) linkifyNode(node);

    const elements = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const element of elements) if (element.shadowRoot) walk(element.shadowRoot);
  };

  const run = () => {
    try {
      walk(document.body);
    } catch (error) {
      // The addresses stay readable as text; that is a fine place to end up.
    }
  };

  // The frontend renders after this script loads, and re-renders on every state
  // update, so one pass is not enough. The observer catches the rendering, and
  // the timer covers a render that replaces a whole subtree at once.
  try {
    run();
    new MutationObserver(run).observe(document.documentElement, {
      childList: true, subtree: true,
    });
    let left = 20;
    const timer = setInterval(() => {
      run();
      if ((left -= 1) <= 0) clearInterval(timer);
    }, 500);
  } catch (error) {
    // Same as above: without this the page is unchanged, not broken.
  }
})();
