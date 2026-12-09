// Avalonia Settings webview: tabbed, schema-driven editor for the `avalonia.*` configuration.

import type { HostToSettings, SettingField, SettingsTab, SettingsTabId, SettingsToHost } from '../../ui/settingsProtocol';
import { clear, h, icon, iconButton } from '../dom';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; getState(): unknown; setState(state: unknown): void };

const vscode = acquireVsCodeApi();
const send = (message: SettingsToHost) => vscode.postMessage(message);
const root = document.getElementById('app')!;
const saved = (vscode.getState() as { tab?: SettingsTabId } | undefined) ?? {};

let tabs: SettingsTab[] = [];
let active: SettingsTabId = saved.tab ?? 'preview';
let scope: 'user' | 'workspace' = 'user';
let hasWorkspace = false;
let search = '';

window.addEventListener('message', (event: MessageEvent<HostToSettings>) => {
  const message = event.data;
  if (message.type === 'state') {
    tabs = [...message.tabs];
    scope = message.scope;
    hasWorkspace = message.hasWorkspace;
  } else if (message.type === 'show') {
    active = message.tab;
    vscode.setState({ tab: active });
  }
  render();
});

const isDefault = (field: SettingField) => JSON.stringify(field.value) === JSON.stringify(field.defaultValue);

/** Example for the key naming pattern so the effect of tokens is visible. */
function keyExample(pattern: string): string {
  const values: Record<string, string> = {
    View: 'LoginView',
    Element: 'SubmitButton',
    Control: 'SubmitButton',
    Property: 'Content',
    Text: 'SignIn',
  };
  return (
    pattern
      .replace(/\{(\w+)\}/g, (_m, token: string) => values[token] ?? '')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || '(empty)'
  );
}

function renderField(field: SettingField): HTMLElement {
  const set = (value: unknown) => send({ type: 'set', key: field.key, value });
  let control: HTMLElement;
  switch (field.type) {
    case 'boolean':
      control = h(
        'label',
        { class: 'switch' },
        h('input', {
          type: 'checkbox',
          checked: field.value === true,
          onchange: (e: Event) => set((e.target as HTMLInputElement).checked),
        }),
        h('span', { class: 'slider' }),
      );
      break;
    case 'enum': {
      const selected = field.options?.find((o) => o.value === field.value);
      control = h(
        'div',
        { class: 'enum' },
        h(
          'select',
          { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) },
          (field.options ?? []).map((o) => h('option', { value: o.value, selected: o.value === field.value }, o.label)),
        ),
        selected?.description ? h('div', { class: 'hint' }, selected.description) : null,
      );
      break;
    }
    case 'number':
      control = h('input', {
        type: 'number',
        min: field.minimum !== undefined ? String(field.minimum) : undefined,
        max: field.maximum !== undefined ? String(field.maximum) : undefined,
        value: String(field.value ?? ''),
        onchange: (e: Event) => {
          const parsed = Number((e.target as HTMLInputElement).value);
          let next = Number.isFinite(parsed) ? parsed : 0;
          if (field.minimum !== undefined && next < field.minimum) {
            next = field.minimum;
          }
          if (field.maximum !== undefined && next > field.maximum) {
            next = field.maximum;
          }
          set(next);
        },
      });
      break;
    case 'list': {
      const items = Array.isArray(field.value) ? (field.value as string[]) : [];
      const input = h('input', { type: 'text', placeholder: 'Add…', 'aria-label': `Add to ${field.label}` });
      const add = () => {
        const value = input.value.trim();
        if (value && !items.includes(value)) {
          set([...items, value]);
        }
        input.value = '';
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          add();
        }
      });
      control = h(
        'div',
        { class: 'tags' },
        items.map((item) =>
          h(
            'span',
            { class: 'tag' },
            h('span', { class: 'mono' }, item),
            iconButton('close', `Remove ${item}`, () => set(items.filter((i) => i !== item)), 'small'),
          ),
        ),
        input,
        iconButton('add', 'Add', add),
      );
      break;
    }
    default: {
      const input = h('input', {
        type: 'text',
        value: String(field.value ?? ''),
        placeholder: String(field.defaultValue ?? ''),
        onchange: (e: Event) => set((e.target as HTMLInputElement).value),
      });
      if (field.key === 'avalonia.i18n.keyPattern') {
        const example = h('div', { class: 'hint mono' }, `e.g. ${keyExample(String(field.value ?? ''))}`);
        input.addEventListener('input', () => (example.textContent = `e.g. ${keyExample(input.value)}`));
        control = h('div', null, input, example);
      } else {
        control = input;
      }
    }
  }
  return h(
    'div',
    { class: `field ${field.type}`, dataset: { key: field.key } },
    h(
      'div',
      { class: 'label' },
      h('span', { class: 'name' }, field.label),
      field.userOnly ? h('span', { class: 'badge subtle', title: 'Stored in User settings only for security' }, 'user only') : null,
      field.workspaceOverride && !field.userOnly
        ? h('span', { class: 'badge subtle', title: 'Set in the workspace settings (overrides the user value)' }, 'workspace')
        : null,
      !isDefault(field) ? iconButton('discard', 'Reset to default', () => send({ type: 'reset', key: field.key }), 'small') : null,
    ),
    field.description ? h('div', { class: 'description' }, field.description) : null,
    h('div', { class: 'control' }, control),
    h('div', { class: 'key mono' }, field.key),
  );
}

function render(): void {
  // Keep focus in text inputs across re-renders triggered by our own updates.
  const focusedKey = (document.activeElement?.closest('.field') as HTMLElement | null)?.dataset.key;
  clear(root);
  const tab = tabs.find((t) => t.id === active) ?? tabs[0];
  root.append(
    h(
      'header',
      { class: 'header' },
      icon('gear'),
      h('h1', null, 'Avalonia Settings'),
      h('span', { class: 'spacer' }),
      h('input', {
        type: 'search',
        class: 'search',
        placeholder: 'Search settings…',
        value: search,
        oninput: (e: Event) => {
          search = (e.target as HTMLInputElement).value;
          renderBody();
        },
      }),
      h(
        'div',
        { class: 'scope', role: 'radiogroup', 'aria-label': 'Save to' },
        h(
          'button',
          {
            class: scope === 'user' ? 'active' : '',
            onclick: () => send({ type: 'scope', scope: 'user' }),
            title: 'Save to your user settings',
          },
          'User',
        ),
        h(
          'button',
          {
            class: scope === 'workspace' ? 'active' : '',
            disabled: !hasWorkspace,
            onclick: () => send({ type: 'scope', scope: 'workspace' }),
            title: 'Save to this workspace (.vscode/settings.json)',
          },
          'Workspace',
        ),
      ),
      iconButton('json', 'Open settings.json', () => send({ type: 'openJson' })),
    ),
    h(
      'nav',
      { class: 'tabs', role: 'tablist' },
      tabs.map((t) =>
        h(
          'button',
          {
            class: `tab ${t.id === tab?.id ? 'active' : ''}`,
            role: 'tab',
            onclick: () => {
              active = t.id;
              vscode.setState({ tab: active });
              render();
            },
          },
          icon(t.icon),
          h('span', null, t.title),
        ),
      ),
    ),
    h('div', { id: 'body', class: 'body' }),
  );
  renderBody();
  if (focusedKey) {
    (root.querySelector(`.field[data-key="${CSS.escape(focusedKey)}"] input`) as HTMLInputElement | null)?.focus();
  }
}

function renderBody(): void {
  const body = document.getElementById('body');
  if (!body) {
    return;
  }
  clear(body);
  const query = search.trim().toLowerCase();
  const visibleTabs = query ? tabs : tabs.filter((t) => t.id === active);
  for (const tab of visibleTabs) {
    for (const section of tab.sections) {
      const fields = section.fields.filter((f) => !query || `${f.label} ${f.key} ${f.description ?? ''}`.toLowerCase().includes(query));
      if (fields.length === 0) {
        continue;
      }
      body.append(h('section', null, h('h2', null, query ? `${tab.title} › ${section.title}` : section.title), fields.map(renderField)));
    }
  }
  if (!body.hasChildNodes()) {
    body.append(h('div', { class: 'empty' }, 'No settings match.'));
  }
}

render();
send({ type: 'ready' });
