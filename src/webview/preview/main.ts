// Live AXAML preview webview: draws designer frames on a canvas and forwards input.

import {
  DEVICE_PRESETS,
  type HostToPreview,
  type PreviewModifier,
  type PreviewProblem,
  type PreviewSettings,
  type PreviewStatus,
  type PreviewToHost,
  type ThemeFamily,
  type WireframeItem,
} from '../../preview/previewProtocol';
import { clear, h, icon, iconButton } from '../dom';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; getState(): unknown; setState(state: unknown): void };

const vscode = acquireVsCodeApi();
const send = (message: PreviewToHost) => vscode.postMessage(message);
const root = document.getElementById('app')!;

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4];
const saved = (vscode.getState() as { zoom?: number | 'fit' } | undefined) ?? {};

let zoom: number | 'fit' = saved.zoom ?? 'fit';
let settings: PreviewSettings = { theme: 'Default', culture: '', device: 'design' };
let cultures: { value: string; label: string }[] = [{ value: '', label: 'Default language' }];
let fileLabel = '';
let hostLabel = '';
let status: PreviewStatus = 'resolving';
let statusMessage = 'Preparing preview…';
let problem: PreviewProblem | undefined;
let wireframes: WireframeItem[] = [];
let simpleAvailable = false;
/** Frame size in DIPs. */
let frameSize: { width: number; height: number } | undefined;

// ----- Static layout -------------------------------------------------------------------------------

const canvas = h('canvas', { class: 'surface', tabindex: 0, 'aria-label': 'Avalonia preview' });
const context = canvas.getContext('2d', { alpha: true })!;
const stage = h('div', { class: 'stage' }, h('div', { class: 'frame-host' }, canvas));
const overlay = h('div', { class: 'overlay' });
const toolbar = h('div', { class: 'toolbar', role: 'toolbar' });
const statusBar = h('div', { class: 'statusbar' });
root.append(toolbar, h('div', { class: 'viewport' }, stage, overlay), statusBar);

function appendAll(parent: HTMLElement, ...children: (Node | null)[]): void {
  parent.append(...children.filter((child): child is Node => child !== null));
}

function persist(): void {
  vscode.setState({ zoom });
}

function effectiveZoom(): number {
  if (zoom !== 'fit') {
    return zoom;
  }
  if (!frameSize) {
    return 1;
  }
  const available = stage.getBoundingClientRect();
  const fit = Math.min((available.width - 48) / frameSize.width, (available.height - 48) / frameSize.height);
  return Math.max(0.1, Math.min(1, fit));
}

function applyZoom(): void {
  if (!frameSize) {
    return;
  }
  const z = effectiveZoom();
  canvas.style.width = `${frameSize.width * z}px`;
  canvas.style.height = `${frameSize.height * z}px`;
  const zoomLabel = document.getElementById('zoom-label');
  if (zoomLabel) {
    zoomLabel.textContent = `${Math.round(z * 100)}%`;
  }
}

function setZoom(next: number | 'fit'): void {
  zoom = next;
  persist();
  applyZoom();
  renderToolbar();
}

function stepZoom(direction: 1 | -1): void {
  const current = effectiveZoom();
  const next = direction > 0 ? ZOOM_STEPS.find((s) => s > current + 0.001) : [...ZOOM_STEPS].reverse().find((s) => s < current - 0.001);
  setZoom(next ?? current);
}

function updateSettings(change: Partial<PreviewSettings>): void {
  settings = { ...settings, ...change };
  send({ type: 'settings', settings });
  renderToolbar();
}

// ----- Toolbar -------------------------------------------------------------------------------------

function select(
  label: string,
  iconName: string,
  value: string,
  options: { value: string; label: string }[],
  onchange: (value: string) => void,
): HTMLElement {
  return h(
    'label',
    { class: 'select', title: label },
    icon(iconName),
    h(
      'select',
      { 'aria-label': label, onchange: (event: Event) => onchange((event.target as HTMLSelectElement).value) },
      options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)),
    ),
  );
}

function familySelect(): HTMLElement {
  const family = settings.themeFamily ?? 'Fluent';
  const options: { value: ThemeFamily; label: string; disabled?: boolean }[] = [
    { value: 'Fluent', label: 'Fluent' },
    { value: 'Simple', label: simpleAvailable ? 'Simple' : 'Simple (add Avalonia.Themes.Simple)', disabled: !simpleAvailable },
    { value: 'HighContrast', label: 'High contrast' },
  ];
  return h(
    'label',
    { class: 'select', title: 'Theme family' },
    icon('symbol-color'),
    h(
      'select',
      {
        'aria-label': 'Theme family',
        onchange: (event: Event) => updateSettings({ themeFamily: (event.target as HTMLSelectElement).value as ThemeFamily }),
      },
      options.map((o) => h('option', { value: o.value, selected: o.value === family, disabled: o.disabled }, o.label)),
    ),
  );
}

function renderWireframes(): HTMLElement | null {
  if (wireframes.length === 0) {
    return null;
  }
  return h(
    'details',
    { class: 'wireframes' },
    h('summary', null, icon('warning'), ` ${wireframes.length} wireframe${wireframes.length === 1 ? '' : 's'}`),
    h(
      'ul',
      null,
      wireframes.map((item) =>
        h(
          'li',
          null,
          h(
            'a',
            {
              href: '#',
              onclick: (e: Event) => (e.preventDefault(), send({ type: 'openLocation', file: item.file, line: item.line ?? 1 })),
            },
            `${item.name}${item.line ? ` (line ${item.line})` : ''}`,
          ),
          h('div', { class: 'muted' }, item.reason),
        ),
      ),
    ),
  );
}

function renderToolbar(): void {
  clear(toolbar);
  // High contrast is always dark, so the variant buttons have no effect there.
  const highContrast = settings.themeFamily === 'HighContrast';
  const themeButton = (theme: PreviewSettings['theme'], iconName: string, title: string) =>
    h(
      'button',
      {
        class: `segment ${settings.theme === theme && !highContrast ? 'active' : ''}`,
        title: highContrast ? 'High contrast is always dark: pick Fluent or Simple to switch Light/Dark' : title,
        disabled: highContrast,
        'aria-pressed': String(settings.theme === theme && !highContrast),
        onclick: () => updateSettings({ theme }),
      },
      icon(iconName),
    );
  const devices = [
    {
      value: 'design',
      label:
        frameSize && settings.device === 'design'
          ? `Design size (${Math.round(frameSize.width)} × ${Math.round(frameSize.height)})`
          : 'Design size',
    },
    ...DEVICE_PRESETS.map((d) => ({ value: d.id, label: d.label })),
    { value: 'custom', label: settings.customSize ? `Custom ${settings.customSize.width} × ${settings.customSize.height}…` : 'Custom…' },
  ];

  appendAll(
    toolbar,
    h(
      'div',
      { class: 'file', title: fileLabel },
      icon('file-code'),
      h('span', null, fileLabel.split('/').pop() ?? ''),
      hostLabel ? h('span', { class: 'muted' }, ` · via ${hostLabel}`) : null,
    ),
    h('span', { class: 'spacer' }),
    h(
      'div',
      { class: 'group' },
      iconButton('zoom-out', 'Zoom out (Ctrl+-)', () => stepZoom(-1)),
      h(
        'button',
        { id: 'zoom-label', class: 'zoom-label', title: 'Reset to 100% (Ctrl+0)', onclick: () => setZoom(1) },
        `${Math.round(effectiveZoom() * 100)}%`,
      ),
      iconButton('zoom-in', 'Zoom in (Ctrl+=)', () => stepZoom(1)),
      iconButton('screen-full', 'Fit to window', () => setZoom('fit'), zoom === 'fit' ? 'active' : ''),
    ),
    h(
      'div',
      { class: 'group segmented', role: 'radiogroup', 'aria-label': 'Theme' },
      themeButton('Default', 'color-mode', 'Application theme'),
      themeButton('Light', 'lightbulb', 'Light theme'),
      themeButton('Dark', 'lightbulb-autofix', 'Dark theme'),
    ),
    familySelect(),
    iconButton(
      'inspect',
      settings.inspector ? 'Hide custom control inspector' : 'Show custom control inspector (outlines, names, property values)',
      () => updateSettings({ inspector: !settings.inspector }),
      settings.inspector ? 'active' : '',
    ),
    cultures.length > 1 ? select('Preview language', 'globe', settings.culture, cultures, (culture) => updateSettings({ culture })) : null,
    select('Device / resolution', 'device-desktop', settings.device, devices, (device) => {
      if (device === 'custom') {
        // window.prompt() is blocked in sandboxed VS Code webviews; ask the extension host to show an InputBox.
        send({ type: 'pickCustomSize' });
        renderToolbar();
        return;
      }
      updateSettings({ device });
    }),
    renderWireframes(),
    iconButton('debug-restart', 'Rebuild and restart the previewer', () => send({ type: 'rebuild' })),
  );
}

// ----- Status and problems -------------------------------------------------------------------------

function renderStatus(): void {
  clear(statusBar);
  const busy = status === 'resolving' || status === 'building' || status === 'starting' || status === 'rendering';
  appendAll(
    statusBar,
    h('span', { class: `dot ${status}` }),
    busy ? h('span', { class: 'codicon codicon-loading codicon-modifier-spin' }) : null,
    h('span', { class: 'message' }, statusMessage || labelFor(status)),
    status === 'stale' ? h('button', { class: 'link', onclick: () => send({ type: 'rebuild' }) }, 'Rebuild now') : null,
    h('span', { class: 'spacer' }),
    frameSize ? h('span', { class: 'muted' }, `${Math.round(frameSize.width)} × ${Math.round(frameSize.height)}`) : null,
  );
  stage.classList.toggle('busy', busy && !frameSize);
}

function labelFor(value: PreviewStatus): string {
  switch (value) {
    case 'ready':
      return 'Live';
    case 'stale':
      return 'Out of date';
    case 'error':
      return 'Error';
    default:
      return '';
  }
}

function renderProblem(): void {
  clear(overlay);
  overlay.className = 'overlay';
  if (!problem) {
    return;
  }
  // XAML errors keep the last good frame visible underneath; setup/build errors replace it.
  const banner = problem.kind === 'xaml' || problem.kind === 'warning';
  overlay.classList.add(banner ? 'banner' : 'card');
  const location =
    problem.line !== undefined
      ? h(
          'a',
          {
            href: '#',
            onclick: (e: Event) => (e.preventDefault(), send({ type: 'openLocation', line: problem!.line!, column: problem!.column })),
          },
          `Line ${problem.line}${problem.column ? `, column ${problem.column}` : ''}`,
        )
      : null;
  const actions = h(
    'div',
    { class: 'actions' },
    problem.action === 'rebuild'
      ? h('button', { class: 'button primary', onclick: () => send({ type: 'rebuild' }) }, icon('debug-restart'), ' Rebuild')
      : null,
    problem.action === 'trust'
      ? h(
          'button',
          { class: 'button primary', onclick: () => send({ type: 'action', action: 'trust' }) },
          icon('shield'),
          ' Manage Workspace Trust',
        )
      : null,
    h('button', { class: 'button secondary', onclick: () => send({ type: 'action', action: 'log' }) }, icon('output'), ' Show log'),
  );
  overlay.append(
    h(
      'div',
      { class: `problem ${problem.kind}`, role: 'alert' },
      h(
        'div',
        { class: 'title' },
        icon(banner ? 'warning' : 'error'),
        h('span', null, problem.title),
        location ? h('span', { class: 'muted' }, ' · ') : null,
        location,
        banner ? h('span', { class: 'spacer' }) : null,
        banner
          ? h('button', { class: 'icon-button', title: 'Dismiss', onclick: () => ((problem = undefined), renderProblem()) }, icon('close'))
          : null,
      ),
      h('div', { class: 'message' }, problem.message),
      problem.items && problem.items.length > 0
        ? h(
            'ul',
            { class: 'items' },
            problem.items.map((item) =>
              h(
                'li',
                null,
                item.file
                  ? h(
                      'a',
                      {
                        href: '#',
                        onclick: (e: Event) => (
                          e.preventDefault(),
                          send({ type: 'openLocation', file: item.file, line: item.line ?? 1, column: item.column })
                        ),
                      },
                      item.label,
                    )
                  : item.label,
              ),
            ),
          )
        : null,
      problem.details && problem.kind !== 'xaml'
        ? h('details', null, h('summary', null, 'Details'), h('pre', null, problem.details))
        : null,
      banner ? null : actions,
    ),
  );
}

// ----- Frames ----------------------------------------------------------------------------------------

function drawFrame(message: Extract<HostToPreview, { type: 'frame' }>): void {
  // The host sends the next frame only after this acknowledgement, so it must always be sent.
  try {
    paintFrame(message);
  } finally {
    send({ type: 'frameDrawn' });
  }
}

function paintFrame(message: Extract<HostToPreview, { type: 'frame' }>): void {
  const { width, height, stride, scale } = message;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    !Number.isInteger(stride) ||
    width <= 0 ||
    height <= 0 ||
    stride < width * 4
  ) {
    return;
  }
  const data = message.data instanceof Uint8Array ? message.data : new Uint8Array(message.data as ArrayLike<number>);
  if (data.byteLength < height * stride) {
    return;
  }
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  let pixels: Uint8ClampedArray<ArrayBuffer>;
  if (stride === width * 4) {
    pixels = new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, width * height * 4);
  } else {
    pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      pixels.set(data.subarray(y * stride, y * stride + width * 4), y * width * 4);
    }
  }
  context.putImageData(new ImageData(pixels, width, height), 0, 0);
  const size = { width: width / (scale || 1), height: height / (scale || 1) };
  const changed = !frameSize || frameSize.width !== size.width || frameSize.height !== size.height;
  frameSize = size;
  applyZoom();
  if (changed) {
    renderToolbar();
    renderStatus();
  }
  stage.classList.remove('busy');
}

// ----- Input -----------------------------------------------------------------------------------------

function modifiers(event: MouseEvent | KeyboardEvent): PreviewModifier[] {
  const list: PreviewModifier[] = [];
  if (event.altKey) list.push('alt');
  if (event.ctrlKey) list.push('control');
  if (event.shiftKey) list.push('shift');
  if (event.metaKey) list.push('meta');
  return list;
}

function toDip(event: MouseEvent): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const z = effectiveZoom();
  return { x: (event.clientX - rect.left) / z, y: (event.clientY - rect.top) / z };
}

let pendingMove: PointerEvent | undefined;
canvas.addEventListener('pointermove', (event) => {
  // Coalesce moves to one per animation frame.
  if (!pendingMove) {
    requestAnimationFrame(() => {
      const move = pendingMove!;
      pendingMove = undefined;
      send({ type: 'pointer', kind: 'move', ...toDip(move), button: -1, buttons: move.buttons, modifiers: modifiers(move) });
    });
  }
  pendingMove = event;
});
canvas.addEventListener('pointerdown', (event) => {
  canvas.focus();
  canvas.setPointerCapture(event.pointerId);
  send({ type: 'pointer', kind: 'down', ...toDip(event), button: event.button, buttons: event.buttons, modifiers: modifiers(event) });
});
canvas.addEventListener('pointerup', (event) => {
  send({ type: 'pointer', kind: 'up', ...toDip(event), button: event.button, buttons: event.buttons, modifiers: modifiers(event) });
});
canvas.addEventListener('contextmenu', (event) => event.preventDefault());
canvas.addEventListener(
  'wheel',
  (event) => {
    if (event.ctrlKey) {
      // Ctrl+wheel zooms the preview instead of scrolling the content.
      event.preventDefault();
      stepZoom(event.deltaY < 0 ? 1 : -1);
      return;
    }
    event.preventDefault();
    const lines = event.deltaMode === 1 ? 1 : 100;
    send({ type: 'wheel', ...toDip(event), deltaX: -event.deltaX / lines, deltaY: -event.deltaY / lines, modifiers: modifiers(event) });
  },
  { passive: false },
);
canvas.addEventListener('keydown', (event) => {
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    send({ type: 'text', text: event.key });
  }
});
window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey)) {
    return;
  }
  if (event.key === '=' || event.key === '+') {
    event.preventDefault();
    stepZoom(1);
  } else if (event.key === '-') {
    event.preventDefault();
    stepZoom(-1);
  } else if (event.key === '0') {
    event.preventDefault();
    setZoom(1);
  }
});
new ResizeObserver(() => zoom === 'fit' && applyZoom()).observe(stage);

// ----- Messages --------------------------------------------------------------------------------------

window.addEventListener('message', (event: MessageEvent<HostToPreview>) => {
  const message = event.data;
  switch (message.type) {
    case 'frame':
      drawFrame(message);
      break;
    case 'status':
      status = message.status;
      statusMessage = message.message ?? '';
      renderStatus();
      break;
    case 'problem':
      problem = message.problem;
      renderProblem();
      break;
    case 'wireframes':
      wireframes = [...message.items];
      renderToolbar();
      break;
    case 'config':
      simpleAvailable = message.simpleAvailable ?? false;
      fileLabel = message.file;
      hostLabel = message.host ?? '';
      cultures = [...message.cultures];
      settings = message.settings;
      renderToolbar();
      break;
  }
});

renderToolbar();
renderStatus();
send({ type: 'ready', devicePixelRatio: window.devicePixelRatio || 1 });
