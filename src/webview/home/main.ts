// Sidebar "Home" webview: one-click actions for the most common Avalonia tasks.

import type { HomeState, HomeToHost, HostToHome } from '../../i18n/protocol';
import { clear, h, icon } from '../dom';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();
const send = (message: HomeToHost) => vscode.postMessage(message);
const root = document.getElementById('app')!;
let state: HomeState | undefined;

window.addEventListener('message', (event: MessageEvent<HostToHome>) => {
  if (event.data.type === 'state') {
    state = event.data.state;
    render();
  }
});

interface Action {
  readonly command: string;
  readonly label: string;
  readonly icon: string;
  readonly title?: string;
  readonly requiresProject?: boolean;
  readonly requiresTrust?: boolean;
}

const PLATFORM_ICONS: Record<string, string> = { desktop: 'device-desktop', browser: 'globe', android: 'device-mobile', ios: 'device-mobile', macos: 'device-desktop' };

function actionButton(action: Action, variant: 'tile' | 'row' = 'tile'): HTMLElement {
  const pending = state?.pending.includes(action.command) ?? false;
  const needsProject = action.requiresProject && !state?.hasProject;
  const needsTrust = action.requiresTrust && !state?.trusted;
  const disabled = needsProject || needsTrust;
  const title = needsTrust ? 'Requires a trusted workspace' : needsProject ? 'Open or create an Avalonia project first' : pending ? `${action.title ?? action.label} (coming in a later phase)` : action.title ?? action.label;
  return h(
    'button',
    { class: `action ${variant} ${pending ? 'pending' : ''}`, title, disabled, onclick: () => send({ type: 'command', command: action.command }) },
    icon(action.icon),
    h('span', { class: 'label' }, action.label),
    pending ? h('span', { class: 'soon' }, 'soon') : null,
  );
}

function section(title: string, ...children: (HTMLElement | null)[]): HTMLElement {
  return h('section', null, h('h2', null, title), ...children);
}

function render(): void {
  clear(root);
  const s = state;
  if (!s) {
    root.append(h('p', { class: 'muted' }, 'Loading…'));
    return;
  }

  // Startup project card with run/build.
  if (s.startup) {
    root.append(
      h(
        'div',
        { class: 'card startup' },
        h(
          'button',
          { class: 'startup-info', title: 'Change the startup project', onclick: () => send({ type: 'command', command: 'avalonia.build.selectStartupProject' }) },
          icon(PLATFORM_ICONS[s.startup.platform] ?? 'device-desktop'),
          h('span', { class: 'name' }, s.startup.name),
          h('span', { class: 'meta' }, [s.startup.framework, s.startup.avaloniaVersion ? `Avalonia ${s.startup.avaloniaVersion}` : undefined].filter(Boolean).join(' · ')),
        ),
        h(
          'div',
          { class: 'startup-actions' },
          h('button', { class: 'run', title: 'Run (dotnet run)', disabled: !s.trusted, onclick: () => send({ type: 'command', command: 'avalonia.build.run' }) }, icon('play'), h('span', null, 'Run')),
          h('button', { class: 'build', title: 'Build', disabled: !s.trusted, onclick: () => send({ type: 'command', command: 'avalonia.build.build' }) }, icon('tools')),
          h('button', { class: 'build', title: 'Select target framework', onclick: () => send({ type: 'command', command: 'avalonia.build.selectTargetFramework' }) }, icon('versions')),
        ),
      ),
    );
  } else if (!s.hasProject) {
    root.append(
      h(
        'div',
        { class: 'card welcome' },
        h('p', null, 'No Avalonia project in this workspace yet.'),
        h('button', { class: 'primary', onclick: () => send({ type: 'command', command: 'avalonia.project.create' }) }, icon('add'), h('span', null, 'Create Avalonia Project')),
      ),
    );
  }

  root.append(
    section(
      'Create',
      h(
        'div',
        { class: 'grid' },
        actionButton({ command: 'avalonia.project.create', label: 'Project', icon: 'new-folder', title: 'Create a new Avalonia project' }),
        actionButton({ command: 'avalonia.item.newWindow', label: 'Window', icon: 'window', requiresProject: true }),
        actionButton({ command: 'avalonia.item.newUserControl', label: 'UserControl', icon: 'symbol-class', requiresProject: true }),
        actionButton({ command: 'avalonia.item.newTemplatedControl', label: 'Templated', icon: 'symbol-interface', title: 'New TemplatedControl', requiresProject: true }),
        actionButton({ command: 'avalonia.item.newStyles', label: 'Styles', icon: 'symbol-color', requiresProject: true }),
        actionButton({ command: 'avalonia.item.newResourceDictionary', label: 'Resources', icon: 'library', title: 'New ResourceDictionary', requiresProject: true }),
      ),
    ),
    section(
      'Design',
      h(
        'div',
        { class: 'grid' },
        actionButton({ command: 'avalonia.preview.openToSide', label: 'Preview', icon: 'open-preview', title: 'Open AXAML preview to the side' }),
        actionButton({ command: 'avalonia.navigation.toggleCodeBehind', label: 'Code-behind', icon: 'go-to-file', title: 'Toggle AXAML ↔ code-behind (Alt+O)' }),
        actionButton({ command: 'avalonia.mvvm.generateViewModel', label: 'ViewModel', icon: 'symbol-method', title: 'Generate a ViewModel for the current view' }),
      ),
    ),
    renderLocalization(s),
    section(
      'Tools',
      h(
        'div',
        { class: 'list' },
        actionButton({ command: 'avalonia.devtools.ensureDiagnostics', label: 'Verify DevTools', icon: 'debug-alt', requiresProject: true, requiresTrust: true }, 'row'),
        actionButton({ command: 'avalonia.workspace.configureFileNesting', label: 'File nesting for .axaml.cs', icon: 'list-tree' }, 'row'),
        actionButton({ command: 'avalonia.i18n.configureTranslation', label: 'Configure auto-translate', icon: 'sparkle' }, 'row'),
        actionButton({ command: 'avalonia.showOutput', label: 'Show log', icon: 'output' }, 'row'),
      ),
    ),
  );
}

function renderLocalization(s: HomeState): HTMLElement {
  const loc = s.localization;
  const summary = loc
    ? loc.initialized
      ? h(
          'div',
          { class: 'card localization' },
          h('div', { class: 'loc-head' }, h('span', null, `${loc.project} · ${loc.keys} keys`), h('span', { class: 'badge' }, loc.format.toUpperCase())),
          h(
            'div',
            { class: 'cultures' },
            loc.cultures.map((culture) =>
              h(
                'button',
                {
                  class: `culture ${culture.missing > 0 ? 'has-missing' : ''}`,
                  title: culture.missing > 0 ? `${culture.missing} missing translation(s) — open in Translation Studio` : 'Complete',
                  onclick: () => send({ type: 'command', command: `avalonia.i18n.openTranslationManager?culture=${encodeURIComponent(culture.name)}` }),
                },
                h('span', null, culture.name),
                culture.missing > 0 ? h('span', { class: 'missing' }, String(culture.missing)) : icon('check'),
              ),
            ),
          ),
        )
      : h('div', { class: 'card localization muted' }, `${loc.project} is not localized yet.`)
    : null;
  return section(
    'Localize',
    summary,
    h(
      'div',
      { class: 'grid' },
      actionButton({ command: 'avalonia.i18n.openTranslationManager', label: 'Translations', icon: 'globe', title: 'Open Translation Studio', requiresProject: true }),
      actionButton({ command: 'avalonia.i18n.extractStrings', label: 'Extract', icon: 'symbol-string', title: 'Find hard-coded strings and move them to resources', requiresProject: true }),
      actionButton({ command: 'avalonia.i18n.addLanguage', label: 'Language', icon: 'add', title: 'Add a language', requiresProject: true }),
    ),
  );
}

render();
send({ type: 'ready' });
