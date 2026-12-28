// Tidies the board's own page, which the web server draws from entities alone:
// it has no link type, no way to show a note, and takes no custom HTML.
//
//   - A row whose value is an address becomes a link on its NAME, with only the
//     host left in the value. The whole address wrapped over two lines was the
//     untidiest thing on the page, and nobody needs to read it to click it.
//   - The row listing the beds is drawn as a line per bed, the signal against
//     the name and the address and age underneath, the way the Homey app shows
//     the same thing.
//   - A text field saves itself when you click away from it, not only on Enter.
//
// Two things were measured on the board on 2026-12-28 and the rest follows from
// them. A row is <div class="entity-row"> with three children, the second the
// name and the third the value. And a plain change event on a text input posts
// /text/<name>/set?value=... which is all that saving a field takes.
//
// The page's own framework keeps the value nodes updated, so they must not be
// written to: replacing one detaches its binding and the row then freezes on
// whatever was there at the time. Every rewrite here therefore hides the
// original node and draws a sibling next to it, rebuilt whenever the original
// changes. That mistake froze the bed list on its first value, with both beds
// reading "0s ago" minutes apart.
//
// Nothing here is required for the page to work. Every step sits in a try, and
// a step that fails leaves the row exactly as the web server drew it.
(() => {
  const MIRROR = 'data-tidied';
  const COMMITS = 'data-commits-on-blur';
  const BEDS = 'Bed Proxy Beds';
  const BED = /^(.*?) (-?\d+) dBm, (\S+) ago \((.*)\)$/;
  const ADDRESS = /^https?:\/\/\S+$/;

  // The value node the framework owns, and a sibling of ours to draw into.
  const mirrorOf = (cell) => {
    const source = Array.prototype.find.call(cell.children, (c) => !c.hasAttribute(MIRROR));
    if (!source) return null;
    const value = source.textContent.trim();
    if (!value) return null;

    let mirror = Array.prototype.find.call(cell.children, (c) => c.hasAttribute(MIRROR));
    if (!mirror) {
      mirror = document.createElement('div');
      mirror.setAttribute(MIRROR, '');
      cell.appendChild(mirror);
    }
    source.style.display = 'none';
    if (mirror.getAttribute(MIRROR) === value) return null;
    mirror.setAttribute(MIRROR, value);
    mirror.textContent = '';
    return { mirror, value };
  };

  const linkTo = (address, text) => {
    const anchor = document.createElement('a');
    anchor.href = address;
    anchor.textContent = text;
    anchor.title = address;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  };

  const drawAddress = (nameCell, cell, address) => {
    // The value is dropped, not shortened. Even the host alone said nothing:
    // two of these rows would both have read "homey.app", and the name already
    // says which is which.
    mirrorOf(cell);

    // The name is the easy thing to hit, so that is what the link is on.
    if (nameCell.getAttribute(MIRROR) !== address) {
      nameCell.setAttribute(MIRROR, address);
      const label = nameCell.textContent.trim();
      nameCell.textContent = '';
      nameCell.appendChild(linkTo(address, label));
    }
  };

  const drawBeds = (cell) => {
    const drawn = mirrorOf(cell);
    if (!drawn) return;
    drawn.mirror.style.textAlign = 'right';

    for (const part of drawn.value.split(' | ')) {
      const found = BED.exec(part);
      const line = document.createElement('div');
      line.style.marginTop = '6px';
      if (!found) {
        line.textContent = part;
      } else {
        const top = document.createElement('div');
        top.textContent = found[1] + '\u2003' + found[2] + ' dBm';
        const under = document.createElement('div');
        under.textContent = found[4] + ' \u00b7 ' + found[3] + ' ago';
        under.style.opacity = '0.65';
        under.style.fontSize = '0.85em';
        line.appendChild(top);
        line.appendChild(under);
      }
      drawn.mirror.appendChild(line);
    }
  };

  const commitOnBlur = (root) => {
    for (const input of root.querySelectorAll('input[id^="text/"]')) {
      if (input.hasAttribute(COMMITS)) continue;
      input.setAttribute(COMMITS, '');
      input.addEventListener('blur', () => {
        try {
          input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        } catch (error) {
          // Enter still saves the field; this was only the shortcut.
        }
      });
    }
  };

  const tidy = (root) => {
    if (!root || !root.querySelectorAll) return;

    for (const row of root.querySelectorAll('.entity-row')) {
      try {
        const cells = row.children;
        if (cells.length < 3) continue;
        const name = cells[1].textContent.trim();
        const value = cells[2].textContent.trim();
        if (name === BEDS || name.endsWith(BEDS)) drawBeds(cells[2]);
        else if (ADDRESS.test(value)) drawAddress(cells[1], cells[2], value);
      } catch (error) {
        // That row stays as it was drawn; the others are still worth trying.
      }
    }

    try {
      commitOnBlur(root);
    } catch (error) {
      // Then the fields behave as before: confirm them with Enter.
    }

    for (const element of root.querySelectorAll('*')) {
      if (!element.shadowRoot) continue;
      watch(element.shadowRoot);
      tidy(element.shadowRoot);
    }
  };

  // A MutationObserver does NOT cross a shadow boundary, and this page draws
  // everything inside one. Watching only the document therefore never fires,
  // which left every row untouched. Each shadow root is watched as it is found.
  const watched = new WeakSet();
  const watch = (root) => {
    if (watched.has(root)) return;
    watched.add(root);
    try {
      new MutationObserver(() => run()).observe(root, { childList: true, subtree: true });
    } catch (error) {
      // The timer below still covers it.
    }
  };

  const run = () => {
    try {
      tidy(document.body);
    } catch (error) {
      // The page is unchanged, which is a fine place to end up.
    }
  };

  try {
    run();
    // The page renders after this script loads, so the first pass finds nothing
    // and has to be repeated. The observers above take over once the shadow
    // roots exist; this timer is what gets us there, and what covers a render
    // that replaces a whole root at once.
    watch(document.documentElement);
    setInterval(run, 2000);
  } catch (error) {
    // Without this the page is as the web server drew it, not broken.
  }
})();
