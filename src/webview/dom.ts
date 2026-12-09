// Tiny DOM helpers shared by the webview apps (no framework).

type Child = Node | string | number | false | null | undefined;
type Props = Record<string, unknown> & { class?: string; style?: string; dataset?: Record<string, string> };

const BLOCKED_PROPS = new Set(['innerHTML', 'outerHTML', 'srcdoc']);

/** Creates an element: `h('button', { class: 'primary', onclick }, 'Save')`. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props | null = null,
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false || BLOCKED_PROPS.has(name)) {
      continue;
    }
    if (name === 'class') {
      element.className = String(value);
    } else if (name === 'dataset') {
      Object.assign(element.dataset, value);
    } else if (name.startsWith('on') && typeof value === 'function') {
      element.addEventListener(name.slice(2), value as EventListener);
    } else if (name in element && name !== 'style' && name !== 'list') {
      (element as unknown as Record<string, unknown>)[name] = value;
    } else {
      element.setAttribute(name, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) {
      continue;
    }
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

export function icon(name: string, title?: string): HTMLElement {
  return h('span', { class: `codicon codicon-${name}`, title, 'aria-hidden': title ? undefined : 'true' });
}

export function iconButton(name: string, title: string, onclick: (event: MouseEvent) => void, extraClass = ''): HTMLButtonElement {
  return h('button', { class: `icon-button ${extraClass}`, title, 'aria-label': title, onclick }, icon(name));
}

export function button(
  label: string,
  onclick: (event: MouseEvent) => void,
  options: { icon?: string; primary?: boolean; title?: string; disabled?: boolean } = {},
): HTMLButtonElement {
  return h(
    'button',
    { class: `button ${options.primary ? 'primary' : 'secondary'}`, onclick, title: options.title, disabled: options.disabled },
    options.icon ? icon(options.icon) : null,
    h('span', null, label),
  );
}

export function clear(element: HTMLElement): void {
  element.replaceChildren();
}
