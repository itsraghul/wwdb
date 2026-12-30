// Small page helpers. All text goes in as text, never as HTML.
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'css') for (const [k, v] of Object.entries(value)) node.style.setProperty(k, v);
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter(c => c !== undefined && c !== null && c !== false));
  return node;
}

export const plural = (n, [one, many]) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const outside = (href, text) => el('a', { href, target: '_blank', rel: 'noopener' }, text);

// A button for anything that can't be undone: the second press, within 8 seconds, does it.
// `warn` is told about the first press, so it can be read out.
export function pressTwice(label, warn, action, props = {}) {
  let timer = 0;
  const button = el('button', { type: 'button', 'data-act': true, ...props }, label);
  const calm = () => { clearTimeout(timer); timer = 0; button.textContent = label; button.classList.remove('armed'); };
  button.addEventListener('click', () => {
    if (timer) { calm(); action(); return; }
    timer = setTimeout(calm, 8000);
    button.textContent = 'Press again to confirm';
    button.classList.add('armed');
    warn(`Press the button again to confirm: ${label}.`);
  });
  return button;
}
