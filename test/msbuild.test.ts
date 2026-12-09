import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateProject,
  expandProperties,
  majorVersion,
  parseMsBuildXml,
  platformOf,
  supportsFileScopedNamespaces,
} from '../src/project/msbuild';
import { fixture } from './helpers';

describe('msbuild: real Avalonia 12 template output', () => {
  it('evaluates the single-project MVVM app', () => {
    const model = evaluateProject('MvvmApp', parseMsBuildXml(fixture('mvvm', 'MvvmApp.csproj')));
    assert.equal(model.rootNamespace, 'MvvmApp');
    assert.equal(model.assemblyName, 'MvvmApp');
    assert.deepEqual(model.targetFrameworks, ['net10.0']);
    assert.equal(model.outputType, 'WinExe');
    assert.equal(model.avaloniaVersion, '12.1.4');
    assert.equal(model.isAvalonia, true);
    assert.equal(model.isExecutable, true);
    assert.equal(model.nullable, true);
    assert.equal(model.usesCentralPackageManagement, false);
    assert.ok(model.packages.has('communitytoolkit.mvvm'));
    // Element-form PackageReference with child elements and conditions.
    assert.equal(model.packages.get('avaloniaui.diagnosticssupport')?.version, '2.2.3');
  });

  it('resolves central package versions for the cross-platform solution', () => {
    const packagesProps = parseMsBuildXml(fixture('xplat', 'Directory.Packages.props'));
    const shared = evaluateProject('XApp', parseMsBuildXml(fixture('xplat', 'XApp', 'XApp.csproj')), { packagesProps });
    assert.equal(shared.avaloniaVersion, '12.1.4');
    assert.equal(shared.isAvalonia, true);
    assert.equal(shared.isExecutable, false);
    assert.equal(shared.langVersion, 'latest');

    const desktop = evaluateProject('XApp.Desktop', parseMsBuildXml(fixture('xplat', 'XApp.Desktop', 'XApp.Desktop.csproj')), {
      packagesProps,
    });
    assert.equal(desktop.isExecutable, true);
    assert.equal(desktop.avaloniaVersion, '12.1.4');
    assert.deepEqual(desktop.projectReferences, ['..\\XApp\\XApp.csproj']);

    const browser = evaluateProject('XApp.Browser', parseMsBuildXml(fixture('xplat', 'XApp.Browser', 'XApp.Browser.csproj')), {
      packagesProps,
    });
    assert.equal(browser.sdk, 'Microsoft.NET.Sdk.WebAssembly');
    assert.equal(browser.isExecutable, true);
    assert.deepEqual(browser.targetFrameworks, ['net10.0-browser']);

    const android = evaluateProject('XApp.Android', parseMsBuildXml(fixture('xplat', 'XApp.Android', 'XApp.Android.csproj')), {
      packagesProps,
    });
    assert.equal(android.isExecutable, true);
    assert.equal(platformOf(android.targetFrameworks[0]), 'android');
  });
});

describe('msbuild: evaluation rules', () => {
  const project = (body: string, attrs = 'Sdk="Microsoft.NET.Sdk"') => parseMsBuildXml(`<Project ${attrs}>${body}</Project>`);

  it('uses RootNamespace, sanitized, and falls back to the project name', () => {
    assert.equal(evaluateProject('My-App', project('')).rootNamespace, 'My_App');
    assert.equal(
      evaluateProject('x', project('<PropertyGroup><RootNamespace>Company.Product</RootNamespace></PropertyGroup>')).rootNamespace,
      'Company.Product',
    );
    assert.equal(
      evaluateProject('Core', project('<PropertyGroup><RootNamespace>$(MSBuildProjectName).Ui</RootNamespace></PropertyGroup>'))
        .rootNamespace,
      'Core.Ui',
    );
  });

  it('expands properties from Directory.Build.props and lets the project override them', () => {
    const buildProps = project(
      '<PropertyGroup><AvaloniaVersion>11.2.3</AvaloniaVersion><TargetFramework>net8.0</TargetFramework></PropertyGroup>',
      '',
    );
    const model = evaluateProject(
      'App',
      project(
        '<PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>' +
          '<ItemGroup><PackageReference Include="Avalonia" Version="$(AvaloniaVersion)" /></ItemGroup>',
      ),
      { buildProps },
    );
    assert.equal(model.avaloniaVersion, '11.2.3');
    assert.deepEqual(model.targetFrameworks, ['net9.0']);
  });

  it('prefers unconditional properties and splits TargetFrameworks', () => {
    const model = evaluateProject(
      'App',
      project(
        "<PropertyGroup Condition=\"'$(Configuration)'=='Release'\"><AssemblyName>Wrong</AssemblyName></PropertyGroup>" +
          '<PropertyGroup><AssemblyName>Right</AssemblyName><TargetFrameworks>net9.0;net9.0-android;net9.0-browser</TargetFrameworks></PropertyGroup>',
      ),
    );
    assert.equal(model.assemblyName, 'Right');
    assert.deepEqual(model.targetFrameworks, ['net9.0', 'net9.0-android', 'net9.0-browser']);
    // A library multi-targeting mobile/browser is still a library.
    assert.equal(model.isExecutable, false);
  });

  it('treats only OutputType Exe/WinExe and WebAssembly projects as executable', () => {
    const app = project(
      '<PropertyGroup><OutputType>Exe</OutputType><TargetFrameworks>net9.0-android;net9.0-ios</TargetFrameworks></PropertyGroup>',
    );
    assert.equal(evaluateProject('App', app).isExecutable, true);
    const library = project(
      '<PropertyGroup><OutputType>Library</OutputType><TargetFrameworks>net9.0;net9.0-android</TargetFrameworks></PropertyGroup>',
    );
    assert.equal(evaluateProject('Lib', library).isExecutable, false);
  });

  it('treats non-Avalonia projects as such', () => {
    const model = evaluateProject('Lib', project('<ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup>'));
    assert.equal(model.isAvalonia, false);
    const refsLib = evaluateProject(
      'Lib',
      project('<ItemGroup><ProjectReference Include="..\\AvaloniaHelpers\\AvaloniaHelpers.csproj" /></ItemGroup>'),
    );
    assert.equal(refsLib.isAvalonia, false);
  });

  it('recognizes projects built against Avalonia sources', () => {
    const model = evaluateProject(
      'ControlCatalog',
      project(
        '<ItemGroup><ProjectReference Include="..\\..\\packages\\Avalonia\\Avalonia.csproj" /><ProjectReference Include="../../src/Avalonia.Themes.Fluent/Avalonia.Themes.Fluent.csproj" /></ItemGroup>',
      ),
    );
    assert.equal(model.isAvalonia, true);
    assert.equal(model.avaloniaVersion, undefined);
  });

  it('leaves unknown properties unexpanded and guards against cycles', () => {
    assert.equal(
      expandProperties('$(Unknown)', () => undefined),
      '$(Unknown)',
    );
    assert.equal(
      expandProperties('$(A)', (name) => (name === 'a' ? '$(A)' : undefined)),
      '$(A)',
    );
  });

  it('parses versions and C# language support', () => {
    assert.equal(majorVersion('11.2.3'), 11);
    assert.equal(majorVersion('[12.0.0, )'), 12);
    assert.equal(majorVersion(undefined), undefined);
    assert.equal(supportsFileScopedNamespaces({ targetFrameworks: ['net8.0'] }), true);
    assert.equal(supportsFileScopedNamespaces({ targetFrameworks: ['netstandard2.0'] }), false);
    assert.equal(supportsFileScopedNamespaces({ targetFrameworks: ['netstandard2.0'], langVersion: 'latest' }), true);
    assert.equal(supportsFileScopedNamespaces({ targetFrameworks: ['net8.0'], langVersion: '9.0' }), false);
    assert.equal(supportsFileScopedNamespaces({ targetFrameworks: ['net472'] }), false);
  });
});
