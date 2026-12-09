// Translation Studio webview app.

import type { Confidence } from '../../i18n/types';
import type { ExtractionRow, HostToStudio, StudioFilter, StudioRow, StudioState, StudioTab, StudioToHost } from '../../i18n/protocol';
import { button, clear, h, icon, iconButton } from '../dom';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; getState(): unknown; setState(state: unknown): void };

const vscode = acquireVsCodeApi();
const send = (message: StudioToHost) => vscode.postMessage(message);
const root = document.getElementById('app')!;
const SVG_NS = 'http://www.w3.org/2000/svg';
const LOGO_PATHS = ['M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5z', 'M8.25 16.5 12 7.25l3.75 9.25', 'M9.6 13.25h4.8'];

function logo(): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of LOGO_PATHS) {
    const pathEl = document.createElementNS(SVG_NS, 'path');
    pathEl.setAttribute('d', d);
    svg.appendChild(pathEl);
  }
  const span = h('span', { class: 'logo' });
  span.appendChild(svg);
  return span;
}

interface ViewState {
  tab: StudioTab;
  filter: StudioFilter;
  search: string;
  culture?: string;
  extractSearch: string;
  confidence: Record<Confidence, boolean>;
}

const saved = (vscode.getState() as Partial<ViewState> | undefined) ?? {};
const view: ViewState = {
  tab: saved.tab ?? 'translations',
  filter: saved.filter ?? 'all',
  search: saved.search ?? '',
  culture: saved.culture,
  extractSearch: saved.extractSearch ?? '',
  confidence: saved.confidence ?? { high: true, medium: true, low: true },
};

let state: StudioState | undefined;
let extraction: ExtractionRow[] = [];
let extractionScope = '';
let extractionScanned = false;
/** Per-row extraction choices, kept across re-renders. */
const choices = new Map<string, { selected: boolean; key: string }>();
let busy: string | undefined;
let error: string | undefined;
let addingKey = false;
/** A state that arrived while a cell was being edited; applied when the edit ends. */
let deferredState: StudioState | undefined;
let editing = false;

function persist(): void {
  vscode.setState(view);
}

window.addEventListener('message', (event: MessageEvent<HostToStudio>) => {
  const message = event.data;
  switch (message.type) {
    case 'state':
      if (editing) {
        deferredState = message.state;
        return;
      }
      state = message.state;
      break;
    case 'extraction':
      extraction = [...message.items];
      extractionScope = message.scope || extractionScope;
      extractionScanned = true;
      for (const item of extraction) {
        if (!choices.has(item.id)) {
          choices.set(item.id, { selected: item.selected, key: item.key });
        }
      }
      break;
    case 'busy':
      busy = message.message;
      break;
    case 'show':
      view.tab = message.tab;
      if (message.filter) {
        view.filter = message.filter;
      }
      if (message.culture !== undefined) {
        view.culture = message.culture;
      }
      persist();
      break;
    case 'error':
      error = message.message;
      break;
  }
  render();
});

// ---------------------------------------------------------------------------------------------
// Helpers

const cultureLabel = (culture: string) => (culture === '' ? (state?.defaultCulture ?? 'default') : culture);

function isMissing(row: StudioRow, culture: string): boolean {
  return !row.values[culture]?.trim();
}

function missingCount(culture: string): number {
  return state ? state.rows.filter((row) => isMissing(row, culture)).length : 0;
}

function visibleRows(): StudioRow[] {
  if (!state) {
    return [];
  }
  const search = view.search.trim().toLowerCase();
  return state.rows.filter((row) => {
    if (view.filter === 'missing') {
      const cultures = view.culture !== undefined && state!.cultures.includes(view.culture) ? [view.culture] : state!.cultures;
      if (!cultures.some((culture) => isMissing(row, culture))) {
        return false;
      }
    }
    if (view.filter === 'unused' && (!state!.usagesScanned || row.usages.length > 0)) {
      return false;
    }
    if (!search) {
      return true;
    }
    return row.key.toLowerCase().includes(search) || Object.values(row.values).some((value) => value.toLowerCase().includes(search));
  });
}

// ---------------------------------------------------------------------------------------------
// Rendering

function render(): void {
  const scrollTop = document.querySelector('.content')?.scrollTop ?? 0;
  clear(root);
  root.append(renderHeader(), renderTabs());
  if (error) {
    root.append(
      h(
        'div',
        { class: 'banner error', role: 'alert' },
        icon('error'),
        h('span', null, error),
        iconButton('close', 'Dismiss', () => {
          error = undefined;
          render();
        }),
      ),
    );
  }
  if (busy) {
    root.append(
      h('div', { class: 'banner info' }, h('span', { class: 'codicon codicon-loading codicon-modifier-spin' }), h('span', null, busy)),
    );
  }
  const content = h('div', { class: 'content' });
  root.append(content);
  if (!state) {
    content.append(h('div', { class: 'empty' }, 'Loading…'));
    return;
  }
  if (state.projects.length === 0) {
    content.append(h('div', { class: 'empty' }, icon('info'), h('p', null, 'No Avalonia projects were found in this workspace.')));
    return;
  }
  content.append(view.tab === 'translations' ? renderTranslations() : renderExtraction());
  content.scrollTop = scrollTop;
}

function renderHeader(): HTMLElement {
  const project = state?.projects.find((p) => p.id === state?.projectId);
  const select = h(
    'select',
    {
      class: 'project-select',
      title: 'Project',
      onchange: (event: Event) => send({ type: 'selectProject', projectId: (event.target as HTMLSelectElement).value }),
    },
    (state?.projects ?? []).map((p) => h('option', { value: p.id, selected: p.id === state?.projectId }, p.name)),
  );
  return h(
    'header',
    { class: 'header' },
    logo(),
    h('h1', null, 'Translation Studio'),
    state && state.projects.length > 1 ? select : project ? h('span', { class: 'project-name' }, project.name) : null,
    project
      ? h(
          'span',
          {
            class: `badge format-${project.format}`,
            title:
              project.format === 'resx'
                ? '.resx + strongly typed class ({x:Static})'
                : 'ResourceDictionary ({DynamicResource}, runtime switching)',
          },
          project.format === 'resx' ? 'RESX' : 'AXAML',
        )
      : null,
    project?.initialized ? h('span', { class: 'muted path' }, project.resourcePath) : null,
    h('span', { class: 'spacer' }),
    iconButton('refresh', 'Reload resources and usages', () => send({ type: 'refresh' })),
  );
}

function renderTabs(): HTMLElement {
  const tab = (id: StudioTab, label: string, count?: number, iconName?: string) =>
    h(
      'button',
      {
        class: `tab ${view.tab === id ? 'active' : ''}`,
        role: 'tab',
        'aria-selected': String(view.tab === id),
        onclick: () => {
          view.tab = id;
          persist();
          if (id === 'extract' && !extractionScanned && state?.projectId) {
            send({ type: 'scan' });
          }
          render();
        },
      },
      iconName ? icon(iconName) : null,
      h('span', null, label),
      count !== undefined ? h('span', { class: 'count' }, String(count)) : null,
    );
  return h(
    'nav',
    { class: 'tabs', role: 'tablist' },
    tab('translations', 'Translations', state?.rows.length, 'globe'),
    tab('extract', 'Extract Strings', extractionScanned ? extraction.length : undefined, 'symbol-string'),
  );
}

// ----- Translations tab ------------------------------------------------------------------------

function renderSetup(): HTMLElement {
  const project = state!.projects.find((p) => p.id === state!.projectId);
  const option = (format: 'resx' | 'axaml', title: string, lines: string[], recommended: boolean) =>
    h(
      'button',
      { class: 'option-card', onclick: () => send({ type: 'initialize', format }) },
      h(
        'div',
        { class: 'option-title' },
        icon(format === 'resx' ? 'file-code' : 'symbol-color'),
        title,
        recommended ? h('span', { class: 'badge' }, 'default') : null,
      ),
      h(
        'ul',
        null,
        lines.map((line) => h('li', null, line)),
      ),
    );
  return h(
    'div',
    { class: 'setup' },
    h('h2', null, `Set up localization for ${project?.name ?? 'this project'}`),
    h(
      'p',
      { class: 'muted' },
      'Choose how translated strings are stored. You can also go straight to extracting strings: the resources are created on first use.',
    ),
    h(
      'div',
      { class: 'options' },
      option(
        'resx',
        '.resx resources',
        [
          'Strings.resx + Strings.bg-BG.resx…',
          'Strongly typed Strings class (compile-time checked)',
          'AXAML: {x:Static lang:Strings.Key}',
          'Language chosen at startup',
        ],
        state!.format === 'resx',
      ),
      option(
        'axaml',
        'AXAML dictionaries',
        [
          'Strings.axaml + Strings.bg-BG.axaml…',
          'Localizer.SetLanguage("bg-BG") at runtime',
          'AXAML: {DynamicResource Key}',
          'Instant language switching',
        ],
        state!.format === 'axaml',
      ),
    ),
    h(
      'div',
      { class: 'actions' },
      button('Scan project for hard-coded strings', () => send({ type: 'scan' }), { icon: 'search' }),
    ),
  );
}

function renderTranslations(): HTMLElement {
  const s = state!;
  const project = s.projects.find((p) => p.id === s.projectId);
  if (project && !project.initialized) {
    return renderSetup();
  }

  const searchBox = h('input', {
    class: 'search',
    type: 'search',
    placeholder: 'Search keys and text…',
    value: view.search,
    oninput: (event: Event) => {
      view.search = (event.target as HTMLInputElement).value;
      persist();
      renderGridOnly();
    },
  });
  const chip = (filter: StudioFilter, label: string, count?: number, title?: string) =>
    h(
      'button',
      {
        class: `chip ${view.filter === filter ? 'active' : ''}`,
        title,
        onclick: () => {
          view.filter = filter;
          if (filter !== 'missing') {
            view.culture = undefined;
          }
          if (filter === 'unused' && !s.usagesScanned) {
            send({ type: 'scanUsages' });
          }
          persist();
          render();
        },
      },
      label,
      count !== undefined ? h('span', { class: 'count' }, String(count)) : null,
    );

  const totalMissing = s.rows.filter((row) => s.cultures.some((c) => isMissing(row, c))).length;
  const unused = s.usagesScanned ? s.rows.filter((row) => row.usages.length === 0).length : undefined;

  const toolbar = h(
    'div',
    { class: 'toolbar' },
    searchBox,
    h(
      'div',
      { class: 'chips' },
      chip('all', 'All', s.rows.length),
      chip(
        'missing',
        view.culture ? `Missing in ${cultureLabel(view.culture)}` : 'Missing',
        view.culture !== undefined ? missingCount(view.culture) : totalMissing,
      ),
      chip('unused', 'Unused', unused, 'Keys not referenced from any .axaml or .cs file'),
    ),
    h('span', { class: 'spacer' }),
    button(
      'Key',
      () => {
        addingKey = true;
        render();
      },
      { icon: 'add', title: 'Add a new key' },
    ),
    button('Language', () => send({ type: 'addLanguage' }), { icon: 'globe', title: 'Add a language (creates the culture file)' }),
    iconButton('cloud-download', 'Import CSV', () => send({ type: 'importCsv' })),
    iconButton('cloud-upload', 'Export CSV', () => send({ type: 'exportCsv' })),
  );

  const container = h('div', { class: 'translations' }, toolbar, h('div', { id: 'grid' }));
  queueMicrotask(renderGridOnly);
  return container;
}

function renderGridOnly(): void {
  const host = document.getElementById('grid');
  if (!host || !state) {
    return;
  }
  const s = state;
  const rows = visibleRows();
  const table = h('table', { class: 'grid' });
  const headerCells = [
    h('th', { class: 'key-col' }, 'Key'),
    ...s.cultures.map((culture) => {
      const missing = missingCount(culture);
      return h(
        'th',
        null,
        h(
          'div',
          { class: 'culture-head' },
          h('span', { class: 'culture-name' }, cultureLabel(culture)),
          culture === '' ? h('span', { class: 'badge subtle' }, 'default') : null,
          missing > 0
            ? h(
                'button',
                {
                  class: 'badge warning',
                  title: `Show the ${missing} key(s) missing in ${cultureLabel(culture)}`,
                  onclick: () => {
                    view.filter = 'missing';
                    view.culture = culture;
                    persist();
                    render();
                  },
                },
                icon('warning'),
                String(missing),
              )
            : null,
          culture !== '' && missing > 0
            ? iconButton('sparkle', s.translationConfigured ? `Auto-translate missing ${culture} values` : 'Configure auto-translate', () =>
                send(s.translationConfigured ? { type: 'autoTranslate', culture } : { type: 'configureTranslation' }),
              )
            : null,
        ),
      );
    }),
    h('th', { class: 'usage-col' }, 'Used in', s.usagesScanned ? null : h('span', { class: 'muted' }, ' (scanning…)')),
  ];
  table.append(h('thead', null, h('tr', null, headerCells)));

  const body = h('tbody');
  if (addingKey) {
    body.append(renderAddKeyRow(s));
  }
  for (const row of rows) {
    body.append(renderRow(s, row));
  }
  table.append(body);
  clear(host);
  if (s.cultures.length === 0) {
    host.append(h('div', { class: 'empty' }, 'No resource files.'));
    return;
  }
  host.append(table);
  if (rows.length === 0 && !addingKey) {
    host.append(
      h(
        'div',
        { class: 'empty' },
        s.rows.length === 0
          ? h(
              'div',
              null,
              h('p', null, 'No strings yet.'),
              button('Scan project for hard-coded strings', () => send({ type: 'scan' }), { icon: 'search', primary: true }),
            )
          : h('p', null, 'No keys match the current filter.'),
      ),
    );
  }
  host.append(
    h(
      'div',
      { class: 'footer muted' },
      `${rows.length} of ${s.rows.length} keys · ${s.cultures.length} language(s) · double-click a key to rename it`,
    ),
  );
}

function renderAddKeyRow(s: StudioState): HTMLElement {
  const keyInput = h('input', { class: 'cell-input mono', placeholder: 'NewKey', 'aria-label': 'New key' });
  const valueInput = h('input', { class: 'cell-input', placeholder: `${cultureLabel('')} text`, 'aria-label': 'Default text' });
  const commit = () => {
    const key = keyInput.value.trim();
    if (!key) {
      return;
    }
    send({ type: 'addKey', key, value: valueInput.value });
    addingKey = false;
  };
  const cancel = () => {
    addingKey = false;
    renderGridOnly();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      commit();
    } else if (event.key === 'Escape') {
      cancel();
    }
  };
  keyInput.addEventListener('keydown', onKey);
  valueInput.addEventListener('keydown', onKey);
  queueMicrotask(() => keyInput.focus());
  return h(
    'tr',
    { class: 'add-row' },
    h('td', null, keyInput),
    h('td', null, valueInput),
    ...s.cultures.slice(1).map(() => h('td', { class: 'muted' }, '')),
    h('td', null, iconButton('check', 'Add (Enter)', commit), iconButton('close', 'Cancel (Esc)', cancel)),
  );
}

function renderRow(s: StudioState, row: StudioRow): HTMLElement {
  const keyCell = h(
    'td',
    { class: 'key-col', title: row.comment ?? row.key },
    h('span', { class: 'key mono', ondblclick: () => startRename(keyCell, row.key) }, row.key),
    h(
      'span',
      { class: 'row-actions' },
      iconButton('edit', 'Rename key (updates references)', () => startRename(keyCell, row.key)),
      iconButton('trash', 'Delete key from all languages', () => send({ type: 'deleteKey', key: row.key })),
    ),
  );
  const valueCells = s.cultures.map((culture) => {
    const value = row.values[culture];
    const missing = isMissing(row, culture);
    const cell = h(
      'td',
      {
        class: `value ${missing ? 'missing' : ''}`,
        tabindex: 0,
        title: missing ? `Missing ${cultureLabel(culture)} translation. Click to edit.` : 'Click to edit',
        onclick: () => startEdit(cell, row, culture),
        onkeydown: (event: KeyboardEvent) => {
          if (event.key === 'Enter' || event.key === 'F2') {
            event.preventDefault();
            startEdit(cell, row, culture);
          }
        },
      },
      missing ? h('span', { class: 'placeholder' }, icon('warning'), ' missing') : h('span', { class: 'text' }, value),
    );
    return cell;
  });
  const usages = h(
    'td',
    { class: 'usage-col' },
    row.usages.length === 0
      ? s.usagesScanned
        ? h('span', { class: 'badge subtle', title: 'No references found in .axaml or .cs files' }, 'unused')
        : null
      : row.usages.slice(0, 3).map((usage) =>
          h(
            'a',
            {
              href: '#',
              class: 'usage',
              title: usage.uri,
              onclick: (e: Event) => (e.preventDefault(), send({ type: 'openLocation', uri: usage.uri, line: usage.line })),
            },
            usage.label,
          ),
        ),
    row.usages.length > 3 ? h('span', { class: 'muted' }, ` +${row.usages.length - 3}`) : null,
  );
  return h('tr', null, keyCell, ...valueCells, usages);
}

function startEdit(cell: HTMLElement, row: StudioRow, culture: string): void {
  if (cell.querySelector('textarea')) {
    return;
  }
  editing = true;
  const original = row.values[culture] ?? '';
  const textarea = h('textarea', { class: 'cell-editor', rows: Math.min(6, Math.max(1, original.split('\n').length)) });
  textarea.value = original;
  let done = false;
  const finish = (commit: boolean) => {
    if (done) {
      return;
    }
    done = true;
    editing = false;
    const value = textarea.value;
    if (deferredState) {
      state = deferredState;
      deferredState = undefined;
    }
    if (commit && value !== original) {
      // Optimistic update so the grid does not flicker back to the old value, even when deferredState arrived.
      const currentRow = state?.rows.find((r) => r.key === row.key) ?? row;
      (currentRow.values as Record<string, string>)[culture] = value;
      send({ type: 'setValue', key: row.key, culture, value });
    }
    renderGridOnly();
  };
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      finish(false);
    }
  });
  textarea.addEventListener('blur', () => finish(true));
  clear(cell);
  cell.append(textarea, h('div', { class: 'hint' }, 'Enter to save · Shift+Enter for a new line · Esc to cancel'));
  textarea.focus();
  textarea.select();
}

function startRename(cell: HTMLElement, key: string): void {
  editing = true;
  const input = h('input', { class: 'cell-input mono', value: key, 'aria-label': 'New key name' });
  let done = false;
  const finish = (commit: boolean) => {
    if (done) {
      return;
    }
    done = true;
    editing = false;
    const next = input.value.trim();
    if (commit && next && next !== key) {
      send({ type: 'renameKey', oldKey: key, newKey: next });
    }
    if (deferredState) {
      state = deferredState;
      deferredState = undefined;
    }
    renderGridOnly();
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      finish(true);
    } else if (event.key === 'Escape') {
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
  clear(cell);
  cell.append(input);
  input.focus();
  input.select();
}

// ----- Extract tab -----------------------------------------------------------------------------

function filteredExtraction(): ExtractionRow[] {
  const search = view.extractSearch.trim().toLowerCase();
  return extraction.filter(
    (item) =>
      view.confidence[item.confidence] &&
      (!search ||
        item.value.toLowerCase().includes(search) ||
        item.file.toLowerCase().includes(search) ||
        (choices.get(item.id)?.key ?? item.key).toLowerCase().includes(search)),
  );
}

function renderExtraction(): HTMLElement {
  const s = state!;
  const project = s.projects.find((p) => p.id === s.projectId);
  const target = project ? `${project.resourcePath}` : '';
  const selectedCount = extraction.filter((item) => item.supported && choices.get(item.id)?.selected).length;
  const counts: Record<Confidence, number> = { high: 0, medium: 0, low: 0 };
  extraction.forEach((item) => counts[item.confidence]++);

  const chip = (confidence: Confidence, label: string, title: string) =>
    h(
      'button',
      {
        class: `chip ${view.confidence[confidence] ? 'active' : ''} conf-${confidence}`,
        title,
        onclick: () => {
          view.confidence[confidence] = !view.confidence[confidence];
          persist();
          render();
        },
      },
      label,
      h('span', { class: 'count' }, String(counts[confidence])),
    );
  const setAll = (predicate: (item: ExtractionRow) => boolean) => {
    for (const item of filteredExtraction()) {
      const choice = choices.get(item.id);
      if (choice && item.supported) {
        choice.selected = predicate(item);
      }
    }
    render();
  };

  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h('input', {
      class: 'search',
      type: 'search',
      placeholder: 'Filter by text, file or key…',
      value: view.extractSearch,
      oninput: (event: Event) => {
        view.extractSearch = (event.target as HTMLInputElement).value;
        persist();
        renderExtractionList();
      },
    }),
    h(
      'div',
      { class: 'chips' },
      chip('high', 'High', 'UI attributes, UI property assignments, dialogs and validation messages'),
      chip('medium', 'Medium', 'ViewModel strings, style setters'),
      chip('low', 'Low', 'Other natural-language strings in code (review before extracting)'),
    ),
    h('span', { class: 'spacer' }),
    h('span', { class: 'muted' }, 'Select:'),
    h('button', { class: 'link', onclick: () => setAll((item) => item.confidence !== 'low') }, 'recommended'),
    h('button', { class: 'link', onclick: () => setAll(() => true) }, 'all'),
    h('button', { class: 'link', onclick: () => setAll(() => false) }, 'none'),
    button(
      'Rescan',
      () => {
        choices.clear();
        send({ type: 'scan' });
      },
      { icon: 'refresh' },
    ),
  );

  const footer = h(
    'div',
    { class: 'extract-footer' },
    h(
      'span',
      { class: 'muted' },
      extractionScope ? `Scanned ${extractionScope} · ` : '',
      `${extraction.length} candidate(s) · ${selectedCount} selected`,
      target ? ` → ${target}` : '',
    ),
    h('span', { class: 'spacer' }),
    button(
      `Extract ${selectedCount} string${selectedCount === 1 ? '' : 's'}`,
      () => {
        const items = extraction
          .filter((item) => item.supported && choices.get(item.id)?.selected)
          .map((item) => ({ id: item.id, key: choices.get(item.id)!.key }));
        if (items.length > 0) {
          send({ type: 'applyExtraction', items });
        }
      },
      { icon: 'arrow-right', primary: true, disabled: selectedCount === 0 || busy !== undefined },
    ),
  );

  const container = h('div', { class: 'extraction' }, toolbar, h('div', { id: 'extract-list' }), footer);
  queueMicrotask(renderExtractionList);
  return container;
}

function renderExtractionList(): void {
  const host = document.getElementById('extract-list');
  if (!host) {
    return;
  }
  clear(host);
  if (!extractionScanned) {
    host.append(
      h(
        'div',
        { class: 'empty' },
        button('Scan project for hard-coded strings', () => send({ type: 'scan' }), { icon: 'search', primary: true }),
      ),
    );
    return;
  }
  if (extraction.length === 0) {
    host.append(h('div', { class: 'empty' }, icon('pass'), h('p', null, 'No hard-coded UI strings found.')));
    return;
  }
  const items = filteredExtraction();
  const byFile = new Map<string, ExtractionRow[]>();
  for (const item of items) {
    const list = byFile.get(item.file) ?? [];
    list.push(item);
    byFile.set(item.file, list);
  }
  const table = h('table', { class: 'grid extract' });
  table.append(
    h(
      'thead',
      null,
      h('tr', null, h('th', { class: 'check-col' }, ''), h('th', null, 'Text'), h('th', null, 'Resource key'), h('th', null, 'Context')),
    ),
  );
  const body = h('tbody');
  for (const [file, rows] of byFile) {
    const fileSelected = rows.filter((r) => r.supported).every((r) => choices.get(r.id)?.selected);
    body.append(
      h(
        'tr',
        { class: 'file-row' },
        h(
          'td',
          { class: 'check-col' },
          h('input', {
            type: 'checkbox',
            checked: fileSelected,
            title: 'Select all in this file',
            onchange: (event: Event) => {
              const checked = (event.target as HTMLInputElement).checked;
              rows.filter((r) => r.supported).forEach((r) => (choices.get(r.id)!.selected = checked));
              render();
            },
          }),
        ),
        h(
          'td',
          { colspan: 3 },
          icon(file.endsWith('.cs') ? 'file-code' : 'file'),
          ' ',
          h('span', { class: 'file-name' }, file),
          h('span', { class: 'muted' }, ` · ${rows.length}`),
        ),
      ),
    );
    for (const item of rows) {
      const choice = choices.get(item.id)!;
      body.append(
        h(
          'tr',
          { class: `${item.supported ? '' : 'disabled'} ${choice.selected ? 'selected' : ''}` },
          h(
            'td',
            { class: 'check-col' },
            h('input', {
              type: 'checkbox',
              checked: choice.selected && item.supported,
              disabled: !item.supported,
              'aria-label': `Extract "${item.value}"`,
              onchange: (event: Event) => {
                choice.selected = (event.target as HTMLInputElement).checked;
                render();
              },
            }),
          ),
          h(
            'td',
            { class: 'value' },
            h('span', { class: 'text' }, item.value),
            item.note ? h('div', { class: 'note' }, icon(item.supported ? 'info' : 'warning'), ' ', item.note) : null,
          ),
          h(
            'td',
            null,
            h('input', {
              class: 'cell-input mono',
              value: choice.key,
              disabled: !item.supported,
              'aria-label': 'Resource key',
              oninput: (event: Event) => {
                choice.key = (event.target as HTMLInputElement).value;
                (event.target as HTMLInputElement).classList.toggle('invalid', !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(choice.key));
              },
            }),
          ),
          h(
            'td',
            { class: 'context' },
            h('span', { class: `badge conf-${item.confidence}` }, item.confidence),
            ' ',
            h(
              'a',
              {
                href: '#',
                onclick: (e: Event) => (e.preventDefault(), send({ type: 'openLocation', uri: item.uri, line: item.line - 1 })),
              },
              `line ${item.line}`,
            ),
            h('span', { class: 'muted' }, ` · ${item.reason}`),
          ),
        ),
      );
    }
  }
  table.append(body);
  host.append(table);
  if (items.length === 0) {
    host.append(h('div', { class: 'empty' }, 'No candidates match the current filter.'));
  }
}

render();
send({ type: 'ready' });
