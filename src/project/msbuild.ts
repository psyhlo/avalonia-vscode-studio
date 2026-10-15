// Lightweight static evaluation of SDK-style MSBuild project files.
// Pure module (no `vscode` import): it only understands the subset of MSBuild needed for tooling
// (properties, PackageReference/PackageVersion items and $(Property) expansion), not targets or imports.

import { XMLParser } from 'fast-xml-parser';
import { sanitizeNamespace } from '../util/naming';

export interface PackageReference {
  readonly name: string;
  readonly version?: string;
  readonly condition?: string;
}

export interface MsBuildDocument {
  readonly sdk?: string;
  /** Unconditional properties keyed by lower-case name; the last definition wins, as in MSBuild. */
  readonly properties: Map<string, string>;
  /** Properties that are only defined under a Condition. Used as a fallback. */
  readonly conditionalProperties: Map<string, string>;
  readonly packageReferences: PackageReference[];
  /** Central package management versions (`<PackageVersion>`), keyed by lower-case package id. */
  readonly packageVersions: Map<string, string>;
  readonly projectReferences: string[];
}

export interface ResolvedPackage {
  readonly name: string;
  readonly version?: string;
  readonly condition?: string;
}

export interface ProjectModel {
  /** Project file name without extension (`$(MSBuildProjectName)`). */
  readonly name: string;
  readonly sdk?: string;
  readonly rootNamespace: string;
  readonly assemblyName: string;
  readonly targetFrameworks: readonly string[];
  readonly outputType?: string;
  readonly langVersion?: string;
  /** `<Nullable>enable</Nullable>` */
  readonly nullable: boolean;
  /** Package references keyed by lower-case package id. */
  readonly packages: ReadonlyMap<string, ResolvedPackage>;
  readonly projectReferences: readonly string[];
  readonly avaloniaVersion?: string;
  readonly isAvalonia: boolean;
  readonly isExecutable: boolean;
  readonly usesCentralPackageManagement: boolean;
}

export interface ImportedDocuments {
  /** Nearest `Directory.Build.props` (imported before the project body). */
  readonly buildProps?: MsBuildDocument;
  /** Nearest `Directory.Packages.props` (central package management). */
  readonly packagesProps?: MsBuildDocument;
}

type XmlNode = Record<string, unknown>;

const ARRAY_PATHS = new Set([
  'Project.PropertyGroup',
  'Project.ItemGroup',
  'Project.ItemGroup.PackageReference',
  'Project.ItemGroup.PackageVersion',
  'Project.ItemGroup.ProjectReference',
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  // fast-xml-parser v5 passes a string here while `jPath` is true (the default), otherwise a matcher object.
  isArray: (_name: string, jpath: unknown) => typeof jpath === 'string' && ARRAY_PATHS.has(jpath),
});

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function attribute(node: unknown, name: string): string | undefined {
  if (!node || typeof node !== 'object') {
    return undefined;
  }
  const wanted = `@_${name}`.toLowerCase();
  for (const [key, value] of Object.entries(node as XmlNode)) {
    if (key.toLowerCase() === wanted && typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function childText(node: unknown, name: string): string | undefined {
  if (!node || typeof node !== 'object') {
    return undefined;
  }
  for (const [key, value] of Object.entries(node as XmlNode)) {
    if (key.toLowerCase() === name.toLowerCase()) {
      return textOf(Array.isArray(value) ? value[value.length - 1] : value);
    }
  }
  return undefined;
}

function textOf(node: unknown): string | undefined {
  if (typeof node === 'string') {
    return node;
  }
  if (typeof node === 'number' || typeof node === 'boolean') {
    return String(node);
  }
  if (node && typeof node === 'object') {
    const text = (node as XmlNode)['#text'];
    return text === undefined ? '' : String(text);
  }
  return undefined;
}

/** Parses an MSBuild XML document (`.csproj`, `Directory.Build.props`, `Directory.Packages.props`). */
export function parseMsBuildXml(xml: string): MsBuildDocument {
  const parsed = parser.parse(xml.replace(/^﻿/, '')) as XmlNode;
  const project = (parsed.Project ?? {}) as XmlNode;

  const properties = new Map<string, string>();
  const conditionalProperties = new Map<string, string>();
  for (const group of asArray(project.PropertyGroup as XmlNode | XmlNode[])) {
    if (!group || typeof group !== 'object') {
      continue;
    }
    const groupConditional = attribute(group, 'Condition') !== undefined;
    for (const [key, raw] of Object.entries(group)) {
      if (key.startsWith('@_') || key === '#text') {
        continue;
      }
      for (const entry of asArray(raw)) {
        const value = textOf(entry);
        if (value === undefined) {
          continue;
        }
        const conditional = groupConditional || attribute(entry, 'Condition') !== undefined;
        (conditional ? conditionalProperties : properties).set(key.toLowerCase(), value);
      }
    }
  }

  const packageReferences: PackageReference[] = [];
  const packageVersions = new Map<string, string>();
  const projectReferences: string[] = [];
  for (const group of asArray(project.ItemGroup as XmlNode | XmlNode[])) {
    if (!group || typeof group !== 'object') {
      continue;
    }
    const groupCondition = attribute(group, 'Condition');
    for (const item of asArray(group.PackageReference as XmlNode | XmlNode[])) {
      const name = attribute(item, 'Include') ?? attribute(item, 'Update');
      if (!name) {
        continue;
      }
      packageReferences.push({
        name,
        version: attribute(item, 'VersionOverride') ?? attribute(item, 'Version') ?? childText(item, 'Version'),
        condition: attribute(item, 'Condition') ?? groupCondition,
      });
    }
    for (const item of asArray(group.PackageVersion as XmlNode | XmlNode[])) {
      const name = attribute(item, 'Include') ?? attribute(item, 'Update');
      const version = attribute(item, 'Version') ?? childText(item, 'Version');
      if (name && version) {
        packageVersions.set(name.toLowerCase(), version);
      }
    }
    for (const item of asArray(group.ProjectReference as XmlNode | XmlNode[])) {
      const include = attribute(item, 'Include');
      if (include) {
        projectReferences.push(include);
      }
    }
  }

  return {
    sdk: attribute(project, 'Sdk'),
    properties,
    conditionalProperties,
    packageReferences,
    packageVersions,
    projectReferences,
  };
}

/** Expands `$(Property)` references. Unknown properties are left untouched. */
export function expandProperties(value: string, lookup: (name: string) => string | undefined, depth = 0): string {
  if (depth > 8 || !value.includes('$(')) {
    return value;
  }
  return value.replace(/\$\(([A-Za-z_][\w.-]*)\)/g, (match, name: string) => {
    const resolved = lookup(name.toLowerCase());
    return resolved === undefined ? match : expandProperties(resolved, lookup, depth + 1);
  });
}

/** Combines a project with its implicit imports and computes the values tooling cares about. */
export function evaluateProject(projectName: string, project: MsBuildDocument, imports: ImportedDocuments = {}): ProjectModel {
  const docs = [imports.buildProps, project].filter((doc): doc is MsBuildDocument => doc !== undefined);

  const builtIns = new Map<string, string>([['msbuildprojectname', projectName]]);
  const lookup = (name: string): string | undefined => {
    for (let i = docs.length - 1; i >= 0; i--) {
      const value = docs[i].properties.get(name);
      if (value !== undefined) {
        return value;
      }
    }
    for (let i = docs.length - 1; i >= 0; i--) {
      const value = docs[i].conditionalProperties.get(name);
      if (value !== undefined) {
        return value;
      }
    }
    return builtIns.get(name);
  };
  const property = (name: string): string | undefined => {
    const raw = lookup(name.toLowerCase());
    if (raw === undefined) {
      return undefined;
    }
    const expanded = expandProperties(raw, lookup).trim();
    return expanded.length > 0 ? expanded : undefined;
  };

  const usesCentralPackageManagement = property('ManagePackageVersionsCentrally')?.toLowerCase() === 'true';
  const centralVersions = imports.packagesProps?.packageVersions ?? new Map<string, string>();

  const packages = new Map<string, ResolvedPackage>();
  for (const doc of docs) {
    for (const ref of doc.packageReferences) {
      const key = ref.name.toLowerCase();
      const rawVersion = ref.version ?? centralVersions.get(key);
      const version = rawVersion === undefined ? undefined : expandProperties(rawVersion, lookup).trim() || undefined;
      packages.set(key, { name: ref.name, version, condition: ref.condition });
    }
  }

  const targetFrameworks = (property('TargetFrameworks') ?? property('TargetFramework') ?? '')
    .split(';')
    .map((tfm) => tfm.trim())
    .filter((tfm) => tfm.length > 0 && !tfm.includes('$('));

  const sdk = project.sdk;
  const outputType = property('OutputType');
  const isAvalonia =
    (sdk?.toLowerCase().includes('avalonia') ?? false) ||
    [...packages.keys()].some((id) => id === 'avalonia' || id.startsWith('avalonia.')) ||
    // Building against Avalonia sources (e.g. the samples in the Avalonia repository).
    project.projectReferences.some((include) => /(^|[\\/])avalonia(\.[\w.]+)?\.csproj$/i.test(include.trim()));
  const isExecutable =
    (outputType !== undefined && /^(win)?exe$/i.test(outputType)) ||
    // Android/iOS heads declare OutputType Exe; a mobile TFM alone also matches multi-targeted libraries.
    (sdk?.toLowerCase().includes('webassembly') ?? false);

  const avaloniaVersion = ['avalonia', 'avalonia.desktop', 'avalonia.browser', 'avalonia.android', 'avalonia.ios']
    .map((id) => packages.get(id)?.version)
    .find((version) => version !== undefined && !version.includes('$('));

  const rootNamespace = sanitizeNamespace(property('RootNamespace') ?? projectName) || '_';

  return {
    name: projectName,
    sdk,
    rootNamespace,
    assemblyName: property('AssemblyName') ?? projectName,
    targetFrameworks,
    outputType,
    langVersion: property('LangVersion'),
    nullable: /^(enable|annotations)$/i.test(property('Nullable') ?? ''),
    packages,
    projectReferences: project.projectReferences,
    avaloniaVersion,
    isAvalonia,
    isExecutable,
    usesCentralPackageManagement,
  };
}

/** Major component of a NuGet version string (`11.2.3` → 11), or `undefined`. */
export function majorVersion(version: string | undefined): number | undefined {
  const match = version ? /^\s*\[?\s*(\d+)/.exec(version) : null;
  return match ? Number(match[1]) : undefined;
}

/** True when every target framework / LangVersion of the project supports C# 10 file-scoped namespaces. */
export function supportsFileScopedNamespaces(model: Pick<ProjectModel, 'langVersion' | 'targetFrameworks'>): boolean {
  const lang = model.langVersion?.toLowerCase();
  if (lang && lang !== 'default') {
    if (lang === 'latest' || lang === 'latestmajor' || lang === 'preview') {
      return true;
    }
    const numeric = Number.parseFloat(lang);
    if (!Number.isNaN(numeric)) {
      return numeric >= 10;
    }
  }
  if (model.targetFrameworks.length === 0) {
    return true;
  }
  return model.targetFrameworks.every((tfm) => {
    const modern = /^net(\d+)\.\d+/i.exec(tfm);
    if (modern) {
      return Number(modern[1]) >= 6;
    }
    // netstandard*, netcoreapp*, net4x (net472, net48) default to C# 7.3–8.
    return false;
  });
}

/** Classifies a target framework moniker by platform. */
export function platformOf(tfm: string): 'desktop' | 'browser' | 'android' | 'ios' | 'macos' {
  const lower = tfm.toLowerCase();
  if (lower.includes('-browser')) {
    return 'browser';
  }
  if (lower.includes('-android')) {
    return 'android';
  }
  if (lower.includes('-ios') || lower.includes('-tvos')) {
    return 'ios';
  }
  if (lower.includes('-maccatalyst') || lower.includes('-macos')) {
    return 'macos';
  }
  return 'desktop';
}
