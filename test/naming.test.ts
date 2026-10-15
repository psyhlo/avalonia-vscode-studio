import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  combineNamespace,
  isValidIdentifier,
  sanitizeIdentifier,
  sanitizeNamespace,
  splitQualifiedName,
  validateProjectName,
  validateTypeName,
  viewModelNameFor,
} from '../src/util/naming';

describe('naming', () => {
  it('sanitizes identifiers like MSBuild/Visual Studio', () => {
    assert.equal(sanitizeIdentifier('My App'), 'My_App');
    assert.equal(sanitizeIdentifier('my-app'), 'my_app');
    assert.equal(sanitizeIdentifier('2D'), '_2D');
    assert.equal(sanitizeIdentifier('class'), '_class');
    assert.equal(sanitizeIdentifier(''), '_');
    assert.equal(sanitizeIdentifier('Ünïcode'), 'Ünïcode');
  });

  it('sanitizes dotted namespaces and drops empty segments', () => {
    assert.equal(sanitizeNamespace('My.Cool-App..Core'), 'My.Cool_App.Core');
    assert.equal(sanitizeNamespace('Company.1st'), 'Company._1st');
  });

  it('combines the root namespace with folder segments', () => {
    assert.equal(combineNamespace('MvvmApp', ['Views', 'Dialogs']), 'MvvmApp.Views.Dialogs');
    assert.equal(combineNamespace('MvvmApp', ['My Folder', 'event']), 'MvvmApp.My_Folder._event');
    assert.equal(combineNamespace('MvvmApp', []), 'MvvmApp');
    assert.equal(combineNamespace('MvvmApp', ['Sub.Folder']), 'MvvmApp.Sub.Folder');
  });

  it('validates type names', () => {
    assert.equal(validateTypeName('LoginView'), undefined);
    assert.equal(validateTypeName('_Private1'), undefined);
    assert.match(validateTypeName('') ?? '', /Enter a name/);
    assert.match(validateTypeName('class') ?? '', /keyword/);
    assert.match(validateTypeName('1View') ?? '', /not a valid/);
    assert.match(validateTypeName('My View') ?? '', /not a valid/);
    assert.equal(isValidIdentifier('Foo'), true);
    assert.equal(isValidIdentifier('foo-bar'), false);
  });

  it('validates project names', () => {
    assert.equal(validateProjectName('My.App'), undefined);
    assert.equal(validateProjectName('My App'), undefined);
    assert.ok(validateProjectName('a/b'));
    assert.ok(validateProjectName('.hidden'));
    assert.ok(validateProjectName('  '));
  });

  it('derives ViewModel names', () => {
    assert.equal(viewModelNameFor('MainWindow'), 'MainWindowViewModel');
    assert.equal(viewModelNameFor('LoginView'), 'LoginViewModel');
    assert.equal(viewModelNameFor('Settings'), 'SettingsViewModel');
  });

  it('splits qualified names', () => {
    assert.deepEqual(splitQualifiedName('App.Views.MainWindow'), { namespace: 'App.Views', name: 'MainWindow' });
    assert.deepEqual(splitQualifiedName('MainWindow'), { namespace: '', name: 'MainWindow' });
  });
});
