// Avalonia Control Center: "Quick Actions & Project" sidebar webview.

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

const PLATFORM_ICONS: Record<string, string> = {
  desktop: 'device-desktop',
  browser: 'globe',
  android: 'device-mobile',
  ios: 'device-mobile',
  macos: 'device-desktop',
};

const HOST_BADGES: Record<HomeState['host']['status'], { label: string; icon: string; title: string }> = {
  idle: { label: 'Idle', icon: 'circle-large-outline', title: 'No preview host is running. Open a preview to start one.' },
  compiling: { label: 'Compiling', icon: 'sync~spin', title: 'Building the project for the preview…' },
  ready: { label: 'Ready', icon: 'pass-filled', title: 'The preview host is running.' },
  error: { label: 'Error', icon: 'error', title: 'The preview host reported an error. Click to view the log.' },
};

const run = (command: string) => send({ type: 'command', command });

function actionButton(action: Action, variant: 'tile' | 'row' = 'tile'): HTMLElement {
  const needsProject = action.requiresProject && !state?.hasProject;
  const needsTrust = action.requiresTrust && !state?.trusted;
  const disabled = needsProject || needsTrust;
  const title = needsTrust
    ? 'Requires a trusted workspace'
    : needsProject
      ? 'Open or create an Avalonia project first'
      : (action.title ?? action.label);
  return h(
    'button',
    { class: `action ${variant}`, title, disabled, onclick: () => run(action.command) },
    icon(action.icon),
    h('span', { class: 'label' }, action.label),
  );
}

function section(title: string, ...children: (HTMLElement | null)[]): HTMLElement {
  return h('section', null, h('h2', null, title), ...children);
}

function field(label: string, iconName: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, icon(iconName), label), control);
}

function render(): void {
  clear(root);
  const s = state;
  if (!s) {
    root.append(h('p', { class: 'muted' }, 'Loading…'));
    return;
  }

  // Header: preview host status and settings.
  const badge = HOST_BADGES[s.host.status];
  root.append(
    h(
      'div',
      { class: 'topbar' },
      h(
        'button',
        {
          class: `host-badge ${s.host.status}`,
          title: s.host.message ? `${badge.title}\n${s.host.message}` : badge.title,
          onclick: () => run(s.host.status === 'error' ? 'avalonia.showOutput' : 'avalonia.preview.openToSide'),
        },
        h('span', {
          class: `codicon codicon-${badge.icon.replace('~spin', '')}${badge.icon.includes('~spin') ? ' codicon-modifier-spin' : ''}`,
        }),
        h('span', null, `Preview host: ${badge.label}`),
      ),
      h('span', { class: 'spacer' }),
      h('button', { class: 'icon-button', title: 'Open Avalonia Settings', onclick: () => run('avalonia.settings.open') }, icon('gear')),
    ),
  );

  if (!s.hasProject) {
    root.append(
      h(
        'div',
        { class: 'card welcome' },
        h('p', null, 'No Avalonia project in this workspace yet.'),
        h(
          'button',
          { class: 'primary', onclick: () => run('avalonia.project.create') },
          icon('add'),
          h('span', null, 'Create Avalonia Project'),
        ),
      ),
    );
  }

  // Project switcher: startup project, preview theme, preview culture.
  if (s.hasProject) {
    const projectSelect = h(
      'select',
      {
        onchange: (e: Event) => send({ type: 'selectStartup', id: (e.target as HTMLSelectElement).value }),
        disabled: s.projects.length === 0,
      },
      s.projects.length === 0
        ? h('option', null, 'No executable project')
        : s.projects.map((p) => h('option', { value: p.id, selected: p.id === s.startupId }, p.name)),
    );
    const themeSelect = h(
      'select',
      {
        onchange: (e: Event) =>
          send({ type: 'previewSettings', themeFamily: (e.target as HTMLSelectElement).value as 'Fluent' | 'Simple' | 'HighContrast' }),
      },
      (['Fluent', 'Simple', 'HighContrast'] as const).map((t) =>
        h(
          'option',
          { value: t, selected: t === s.preview.themeFamily, disabled: t === 'Simple' && !s.preview.simpleAvailable },
          t === 'HighContrast' ? 'High contrast' : t === 'Simple' && !s.preview.simpleAvailable ? 'Simple (add Avalonia.Themes.Simple)' : t,
        ),
      ),
    );
    const cultureSelect = h(
      'select',
      {
        onchange: (e: Event) => send({ type: 'previewSettings', culture: (e.target as HTMLSelectElement).value }),
        disabled: s.preview.cultures.length <= 1,
      },
      s.preview.cultures.map((c) => h('option', { value: c.value, selected: c.value === s.preview.culture }, c.label)),
    );
    root.append(
      h(
        'div',
        { class: 'card switcher' },
        field('Startup project', PLATFORM_ICONS[s.startup?.platform ?? 'desktop'] ?? 'device-desktop', projectSelect),
        field('Preview theme', 'symbol-color', themeSelect),
        field('Preview language', 'globe', cultureSelect),
        h(
          'div',
          { class: 'startup-actions' },
          h(
            'button',
            {
              class: 'run',
              title: s.startup ? `Run ${s.startup.name} (${s.startup.framework ?? ''})` : 'Run',
              disabled: !s.trusted || !s.startup,
              onclick: () => run('avalonia.build.run'),
            },
            icon('play'),
            h('span', null, 'Run'),
          ),
          h(
            'button',
            { class: 'build', title: 'Build', disabled: !s.trusted || !s.startup, onclick: () => run('avalonia.build.build') },
            icon('tools'),
          ),
          h(
            'button',
            {
              class: 'build',
              title: 'Select target framework',
              disabled: !s.startup,
              onclick: () => run('avalonia.build.selectTargetFramework'),
            },
            icon('versions'),
          ),
        ),
      ),
    );
  }

  root.append(
    section(
      'Quick actions',
      h(
        'div',
        { class: 'grid' },
        actionButton({
          command: 'avalonia.preview.openToSide',
          label: 'Live Preview',
          icon: 'open-preview',
          title: 'Open the live preview of the active .axaml (or custom control .cs)',
        }),
        actionButton({
          command: 'avalonia.i18n.extractStrings',
          label: 'Extract Strings',
          icon: 'symbol-string',
          title: 'Find hard-coded UI strings and move them to resources',
          requiresProject: true,
        }),
        actionButton({
          command: 'avalonia.i18n.openTranslationManager',
          label: 'Translations',
          icon: 'globe',
          title: 'Open the Translation Studio',
          requiresProject: true,
        }),
        actionButton({ command: 'avalonia.item.newWindow', label: 'Window', icon: 'window', title: 'New Window', requiresProject: true }),
        actionButton({
          command: 'avalonia.item.newUserControl',
          label: 'UserControl',
          icon: 'symbol-class',
          title: 'New UserControl',
          requiresProject: true,
        }),
        actionButton({
          command: 'avalonia.item.newTemplatedControl',
          label: 'Templated',
          icon: 'symbol-interface',
          title: 'New TemplatedControl (class + ControlTheme)',
          requiresProject: true,
        }),
        actionButton({
          command: 'avalonia.preview.cleanRebuild',
          label: 'Clean & Rebuild',
          icon: 'debug-restart',
          title: 'Stop the preview host, clear its copy and rebuild without incremental state',
          requiresTrust: true,
        }),
        actionButton({
          command: 'avalonia.navigation.toggleCodeBehind',
          label: 'Code-behind',
          icon: 'go-to-file',
          title: 'Toggle AXAML ↔ code-behind (Alt+O)',
        }),
        actionButton({
          command: 'avalonia.mvvm.generateViewModel',
          label: 'ViewModel',
          icon: 'symbol-method',
          title: 'Generate a ViewModel for the current view',
        }),
      ),
    ),
    renderLocalization(s),
    section(
      'More',
      h(
        'div',
        { class: 'list' },
        actionButton({ command: 'avalonia.project.create', label: 'New Avalonia project…', icon: 'new-folder' }, 'row'),
        actionButton(
          { command: 'avalonia.item.newStyles', label: 'New Styles / ResourceDictionary…', icon: 'library', requiresProject: true },
          'row',
        ),
        actionButton(
          {
            command: 'avalonia.devtools.ensureDiagnostics',
            label: 'Verify DevTools',
            icon: 'debug-alt',
            requiresProject: true,
            requiresTrust: true,
          },
          'row',
        ),
        actionButton({ command: 'avalonia.i18n.configureTranslation', label: 'Configure auto-translate', icon: 'sparkle' }, 'row'),
        actionButton({ command: 'avalonia.settings.open', label: 'Settings', icon: 'gear' }, 'row'),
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
          h(
            'div',
            { class: 'loc-head' },
            h('span', null, `${loc.project} · ${loc.keys} keys`),
            h('span', { class: 'badge' }, loc.format.toUpperCase()),
          ),
          h(
            'div',
            { class: 'cultures' },
            loc.cultures.map((culture) =>
              h(
                'button',
                {
                  class: `culture ${culture.missing > 0 ? 'has-missing' : ''}`,
                  title: culture.missing > 0 ? `${culture.missing} missing translation(s): open in Translation Studio` : 'Complete',
                  onclick: () => run(`avalonia.i18n.openTranslationManager?culture=${encodeURIComponent(culture.code)}`),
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
    'Localization',
    summary,
    h(
      'div',
      { class: 'list' },
      actionButton(
        {
          command: 'avalonia.i18n.scanActiveFile',
          label: 'Scan active file for hard-coded strings',
          icon: 'search',
          requiresProject: true,
        },
        'row',
      ),
      actionButton({ command: 'avalonia.i18n.addLanguage', label: 'Add language…', icon: 'add', requiresProject: true }, 'row'),
    ),
  );
}

render();
send({ type: 'ready' });
