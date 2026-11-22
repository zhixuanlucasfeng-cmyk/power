import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, isAbsolute, relative, sep } from 'node:path';

// These local workflows are portable across engines. They do not activate plugins or run scripts.
const shared = new Set([
  'api-design', 'better-accessibility', 'better-colors', 'better-interface', 'better-layout',
  'better-typography', 'better-ui', 'better-writing', 'book-to-skill', 'brainstorming',
  'codebase-memory', 'defuddle', 'design-taste-frontend', 'develop-web-game',
  'graphify', 'hallmark', 'impeccable', 'interface-design', 'json-canvas',
  'make-interfaces-feel-better', 'obsidian-bases', 'obsidian-cli', 'obsidian-markdown',
  'playwright-cli', 'ponytail', 'systematic-debugging', 'test-driven-development',
  'verification-before-completion', 'web-design-guidelines', 'writing-plans',
]);

const namePattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const inside = (root, path) => {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
};

export function createSkillLibrary(powerDir, userHome) {
  const roots = [
    ['Power', powerDir],
    ['Codex', join(userHome, '.codex', 'skills')],
    ['Claude', join(userHome, '.claude', 'skills')],
    ['Agents', join(userHome, '.agents', 'skills')],
  ];

  function entries(only) {
    const pluginSkills = roots.slice(1, 3).flatMap(([source, path]) => {
      const cache = join(path, '..', 'plugins', 'cache', 'claude-plugins-official', 'superpowers');
      try {
        const version = readdirSync(cache).filter(v => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => b.localeCompare(a, 'en', {numeric:true}))[0];
        return version ? [[source, join(cache, version, 'skills')]] : [];
      } catch { return []; }
    });
    const paths = [...roots, ...pluginSkills].flatMap(([source, path]) => {
      try {
        const root = realpathSync(path);
        return [[source, root, only ? [only] : readdirSync(root)]];
      } catch { return []; }
    });
    const found = new Map();
    for (const [source, root, names] of paths) {
      for (const name of names) {
        if (!namePattern.test(name) || found.has(name) || (source !== 'Power' && !shared.has(name))) continue;
        try {
          const folder = realpathSync(join(root, name));
          const file = realpathSync(join(folder, 'SKILL.md'));
          if (!inside(folder, file)) continue;
          const trusted = source === 'Power' ? inside(root, folder)
            : paths.some(([label, path]) => label !== 'Power' && inside(path, folder));
          if (!trusted) continue;
          const info = statSync(file);
          if (!info.isFile() || info.size > 100_000) continue;
          const instructions = readFileSync(file, 'utf8');
          const front = instructions.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
          const description = (front.match(/^description:[ \t]*(.*(?:\n[ \t]+[^\n]*)*)/m)?.[1] ?? '')
            .replace(/^[>|][-+]?\s*/, '').trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').slice(0, 400);
          found.set(name, { name, source, description, path: file, instructions });
        } catch { /* A missing or unreadable skill is skipped. */ }
      }
    }
    return found;
  }
  return {
    list: () => [...entries().values()].map(({name, source, description}) => ({name, source, description})),
    read(name) {
      const skill = entries(name).get(name);
      if (!skill) throw Error('共享库中没有这项技能，请先列出可用技能。');
      return skill;
    },
  };
}
