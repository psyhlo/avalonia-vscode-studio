// Messages between the extension host and the preview webview. Pure types.

import type { PreviewTheme } from './xamlTransforms';

export interface DevicePreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export const DEVICE_PRESETS: readonly DevicePreset[] = [
  { id: 'desktop1080p', label: 'Desktop 1920 × 1080', width: 1920, height: 1080 },
  { id: 'laptop', label: 'Laptop 1366 × 768', width: 1366, height: 768 },
  { id: 'tablet', label: 'Tablet 1024 × 768', width: 1024, height: 768 },
  { id: 'tabletPortrait', label: 'Tablet portrait 768 × 1024', width: 768, height: 1024 },
  { id: 'mobile', label: 'Mobile 390 × 844', width: 390, height: 844 },
  { id: 'mobileLandscape', label: 'Mobile landscape 844 × 390', width: 844, height: 390 },
];

export interface PreviewSettings {
  readonly theme: PreviewTheme;
  /** `''` = the neutral (default) language. */
  readonly culture: string;
  /** `'design'` = the file's own design size; a preset id; or `'custom'`. */
  readonly device: string;
  readonly customSize?: { readonly width: number; readonly height: number };
}

export type PreviewStatus = 'resolving' | 'building' | 'starting' | 'rendering' | 'ready' | 'error' | 'stale';

export interface PreviewProblem {
  readonly kind: 'xaml' | 'build' | 'host' | 'setup';
  readonly title: string;
  readonly message: string;
  readonly details?: string;
  readonly items?: readonly { readonly label: string; readonly file?: string; readonly line?: number; readonly column?: number }[];
  /** Line in the previewed file (1-based) for XAML errors. */
  readonly line?: number;
  readonly column?: number;
  readonly action?: 'rebuild' | 'trust' | 'settings';
}

export type HostToPreview =
  | {
      readonly type: 'frame';
      readonly width: number;
      readonly height: number;
      readonly stride: number;
      /** Device pixels per DIP. */
      readonly scale: number;
      readonly data: Uint8Array;
    }
  | { readonly type: 'status'; readonly status: PreviewStatus; readonly message?: string }
  | { readonly type: 'problem'; readonly problem: PreviewProblem | undefined }
  | {
      readonly type: 'config';
      readonly file: string;
      readonly project: string;
      readonly host?: string;
      readonly cultures: readonly { readonly value: string; readonly label: string }[];
      readonly settings: PreviewSettings;
    };

export type PreviewModifier = 'alt' | 'control' | 'shift' | 'meta';

export type PreviewToHost =
  | { readonly type: 'ready'; readonly devicePixelRatio: number }
  | { readonly type: 'frameDrawn' }
  | { readonly type: 'settings'; readonly settings: PreviewSettings }
  | { readonly type: 'rebuild' }
  | { readonly type: 'openLocation'; readonly file?: string; readonly line: number; readonly column?: number }
  | { readonly type: 'action'; readonly action: 'trust' | 'settings' | 'log' }
  | {
      readonly type: 'pointer';
      readonly kind: 'move' | 'down' | 'up';
      readonly x: number;
      readonly y: number;
      readonly button: number;
      readonly buttons: number;
      readonly modifiers: readonly PreviewModifier[];
    }
  | { readonly type: 'wheel'; readonly x: number; readonly y: number; readonly deltaX: number; readonly deltaY: number; readonly modifiers: readonly PreviewModifier[] }
  | { readonly type: 'text'; readonly text: string };
