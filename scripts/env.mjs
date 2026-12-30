import fs from 'node:fs';
import path from 'node:path';

/**
 * Load `.env` from the current working directory for standalone CLI scripts.
 * Existing environment values take precedence over the file.
 */
export function loadEnv(envPath = path.resolve(process.cwd(), '.env')) {
  let content;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return false;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.lastIndexOf('"') > 0) ||
      (value.startsWith("'") && value.lastIndexOf("'") > 0)
    ) {
      const quote = value[0];
      const end = value.lastIndexOf(quote);
      value = value.slice(1, end);
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    process.env[key] = value;
  }
  return true;
}
