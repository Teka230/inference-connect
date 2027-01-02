#!/usr/bin/env node
// Zero-dependency ESM build for inference-connect using Node 22 stripTypeScriptTypes.
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

const files = fs.readdirSync(srcDir).filter((name) => name.endsWith('.ts')).sort();
for (const file of files) {
  const source = fs.readFileSync(path.join(srcDir, file), 'utf8');
  const stripped = stripTypeScriptTypes(source, { mode: 'strip' });
  const rewritten = stripped.replace(/(from\s+['"]\.\/[^'"]+)\.ts(['"])/g, '$1.js$2');
  const outName = file.replace(/\.ts$/, '.js');
  fs.writeFileSync(path.join(distDir, outName), rewritten, 'utf8');
}

console.log(`Built ${files.length} ESM modules into dist/`);
