#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCliArgs } from './cli/args.js';
import { dispatchCommand } from './cli/commands.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

dispatchCommand(parseCliArgs(process.argv.slice(2)), REPO_ROOT)
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('FATAL:', err);
    process.exit(2);
  });
