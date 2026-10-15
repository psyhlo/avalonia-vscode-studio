import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Commands, PENDING_COMMANDS } from '../src/constants';

interface Manifest {
  contributes: {
    commands: { command: string }[];
    menus: Record<string, { command?: string; submenu?: string }[]>;
    submenus: { id: string }[];
    keybindings: { command: string }[];
    configuration: { properties: Record<string, unknown> }[];
  };
}

const manifest = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as Manifest;
const declared = new Set(manifest.contributes.commands.map((c) => c.command));
const known = new Set<string>(Object.values(Commands));

describe('package.json manifest', () => {
  it('declares exactly the commands defined in constants.ts', () => {
    assert.deepEqual([...declared].sort(), [...known].sort());
  });

  it('only references declared commands and submenus in menus and keybindings', () => {
    const submenus = new Set(manifest.contributes.submenus.map((s) => s.id));
    for (const [menu, entries] of Object.entries(manifest.contributes.menus)) {
      for (const entry of entries) {
        if (entry.command) {
          assert.ok(declared.has(entry.command), `${menu} references unknown command ${entry.command}`);
        }
        if (entry.submenu) {
          assert.ok(submenus.has(entry.submenu), `${menu} references unknown submenu ${entry.submenu}`);
        }
      }
    }
    for (const binding of manifest.contributes.keybindings) {
      assert.ok(declared.has(binding.command), `keybinding for unknown command ${binding.command}`);
    }
  });

  it('marks pending commands with known command ids', () => {
    for (const command of PENDING_COMMANDS.keys()) {
      assert.ok(known.has(command));
    }
  });

  it('declares every setting the code reads', () => {
    const properties = new Set(manifest.contributes.configuration.flatMap((section) => Object.keys(section.properties)));
    const source = readFileSync(join(process.cwd(), 'src', 'util', 'config.ts'), 'utf8');
    for (const match of source.matchAll(/get<[^>]+>\('([\w.]+)'/g)) {
      assert.ok(properties.has(`avalonia.${match[1]}`), `avalonia.${match[1]} is not declared in package.json`);
    }
  });
});
