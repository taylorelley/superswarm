// @ts-check
/**
 * Superswarm's skills (`skills/<id>/SKILL.md`), read once at setup and added
 * through OpenCode's skill transform, as OpenCode's own directory scan would:
 * the id is the directory name, the content is the body after the
 * frontmatter, and the path is the absolute `SKILL.md` (which gives the
 * `skill` tool its base directory for supporting files).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { warn } from './log.js';

export const SKILLS_DIR = fileURLToPath(new URL('../skills', import.meta.url));

/**
 * Split `---` frontmatter (one `key: value` per line) from the body.
 * @param {string} raw
 * @returns {{ frontmatter: Record<string, string>, content: string }}
 */
export const splitFrontmatter = (raw) => {
  const text = raw.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { frontmatter: {}, content: text };
  /** @type {Record<string, string>} */
  const frontmatter = {};
  for (const line of match[1].split('\n')) {
    const at = line.indexOf(':');
    if (at <= 0 || /^\s/.test(line)) continue;
    frontmatter[line.slice(0, at).trim()] = line
      .slice(at + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2');
  }
  return { frontmatter, content: text.slice(match[0].length) };
};

/**
 * Every skill under `dir`, sorted by id. Never throws.
 * @param {string} [dir]
 */
export const discoverSkills = (dir = SKILLS_DIR) => {
  /** @type {fs.Dirent[]} */
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    warn(`could not read skills directory ${dir}: ${/** @type {Error} */ (err).message}`);
    return [];
  }
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const file = path.join(dir, entry.name, 'SKILL.md');
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const { frontmatter, content } = splitFrontmatter(raw);
    skills.push({
      id: entry.name,
      name: frontmatter.name || entry.name,
      ...(frontmatter.description ? { description: frontmatter.description } : {}),
      path: file,
      content,
    });
  }
  return skills.sort((a, b) => a.id.localeCompare(b.id));
};

/**
 * Add the skills to a skill editor, leaving an id that already exists alone
 * (a user's own copy wins). Returns the ids added.
 * @param {{ get: (id: string) => unknown, add: (skill: any) => void }} editor
 * @param {{ id: string }[]} skills
 */
export const registerSkills = (editor, skills) => {
  const added = [];
  for (const skill of skills) {
    if (editor.get(skill.id) !== undefined) continue;
    editor.add(skill);
    added.push(skill.id);
  }
  return added;
};
