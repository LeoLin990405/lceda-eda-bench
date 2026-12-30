import { Command } from 'commander';

export interface ParsedCliArgs {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_OPTIONS: ReadonlyArray<[string, string]> = [
  ['agent-name', 'BYO agent display name'],
  ['api-key-env', 'Environment variable holding provider API key'],
  ['base', 'Base project path for diff-judge'],
  ['base-url', 'Custom provider base URL'],
  ['baseline', 'Baseline run directory or vendor/model selector for compare-runs'],
  ['board', 'Fixture board name'],
  ['byo-cmd', 'External BYO agent command template for eval-suite'],
  ['byo-name', 'External BYO agent display name for eval-suite'],
  ['cache', 'Disk cache JSON path for LCSC catalog lookups'],
  ['candidate', 'Candidate run directory or vendor/model selector for compare-runs'],
  ['cmd', 'External BYO agent shell command'],
  ['context-mode', 'Context management mode (raw|managed)'],
  ['contract', 'Firmware pin contract file (.h or .json)'],
  ['converter', 'Path to official kicad-to-easyeda-eprj3 convert-kicad.js script'],
  ['debounce-ms', 'Debounce interval in milliseconds for eda-bench watch'],
  ['decisions', 'Decision ledger JSONL path'],
  ['family', 'Fuzz fault family (auto|value|format|pcb)'],
  ['gerber', 'Gerber ZIP archive path'],
  ['head', 'Head project path for diff-judge'],
  ['id', 'Decision record ID'],
  ['immutable', 'Comma-separated immutable designators'],
  ['key', 'Component attribute key'],
  ['kicad', 'Path to KiCad project directory for import-kicad'],
  ['limit', 'Maximum number of search results to return'],
  ['max-attempts', 'Maximum repair-loop attempts'],
  ['model', 'Model identifier override'],
  ['out', 'Output directory or file path'],
  ['out-dir', 'Output directory'],
  ['pattern', 'Regex pattern for attribute rule'],
  ['photo', 'Path to real-board DSLR photo (.jpg/.png/.webp) for optical BOM reconciliation'],
  ['pins', 'Pin list specification'],
  ['pnp', 'Pick & Place CSV/TSV path'],
  ['port', 'Local loopback HTTP port'],
  ['project', 'Path to .eprj3 file or project directory'],
  ['project-name', 'Output project name for import-kicad'],
  ['protocol', 'Provider API protocol override'],
  ['quote', 'Verbatim human provenance quote'],
  ['rationale', 'Engineering rationale for decision rule'],
  ['reports-dir', 'Reports input directory'],
  ['rule-kind', 'Decision rule kind'],
  ['runs-dir', 'Runs directory'],
  ['seed', 'Deterministic integer seed'],
  ['store', 'Decision ledger JSONL store path'],
  ['studio-url', 'Local EDA-Bench Studio base URL embedded into the .eext extension'],
  ['suite', 'Named benchmark suite profile (smoke-3|core-6|hard-4|industrial-4L|full-10)'],
  ['target', 'Target component designator or net'],
  ['target-type', 'Target type (component|net|global)'],
  ['task', 'Benchmark task ID'],
  ['tasks-dir', 'External JSON task pack directory'],
  ['timeout-sec', 'Per-task timeout in seconds for BYO eval-suite runs'],
  ['title', 'Custom report or viewer title'],
  ['vendor', 'Provider vendor preset ID'],
  ['workspace', 'Workspace directory for Studio'],
];

const BOOLEAN_OPTIONS: ReadonlyArray<[string, string]> = [
  ['audit', 'Run 5-layer hardware audit immediately after KiCad import'],
  ['fail-on-regression', 'Return non-zero exit code when compare-runs detects a regression'],
  ['include-pcb', 'Enable PCB DRC, ratlines, Gerber/PnP DFM & SI/PI checks'],
  ['native-only', 'Query JLCEDA Pro native eda.lib_Device library only without 3rd-party mirror'],
  ['no-native-lib', 'Disable JLCEDA Pro native eda.lib_Device query and use mirror/cache only'],
  ['no-open', 'Do not auto-open browser when starting Studio'],
  ['no-verify-invoke', 'Skip live getCompanionStatus invoke check after extension install'],
  ['offline', 'Use local disk cache only without live HTTP catalog calls'],
  ['once', 'Run one watch attach + baseline cycle and exit (for scripted verification)'],
  ['resume', 'Resume an interrupted eval-suite run by reusing verified non-ERROR tasks'],
  ['strict-extended', 'Require ODB++/3D STEP/PDF extended exports in export-mfg gate'],
  ['verify', 'Run live Oracle verification on generated task'],
  ['verify-lcsc', 'Enrich hardware audit with live/cached LCSC catalog truth'],
];

function camelToKebab(key: string): string {
  return key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

/**
 * Parses CLI arguments using `commander` with strict option typing while
 * preserving the canonical `ParsedCliArgs` contract (INV-AIDD-1).
 */
export function parseCliArgs(argv: string[]): ParsedCliArgs {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    return { cmd: 'help', positional: [], flags: {} };
  }

  const cmd = argv[0]!;
  const rest = argv.slice(1);
  const program = new Command();
  program
    .name(`eda-bench ${cmd}`)
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });

  for (const [flag, desc] of VALUE_OPTIONS) {
    program.option(`--${flag} <value>`, desc);
  }
  for (const [flag, desc] of BOOLEAN_OPTIONS) {
    program.option(`--${flag}`, desc);
  }
  // Commander treats `--no-fault` as negating `fault` (default true -> false when passed)
  program.option('--no-fault', 'Run without injecting task fault');

  program.parse(rest, { from: 'user' });
  const rawOpts = program.opts<Record<string, unknown>>();
  const flags: Record<string, string | boolean> = {};

  for (const [camelKey, val] of Object.entries(rawOpts)) {
    if (camelKey === 'fault') {
      if (val === false) flags['no-fault'] = true;
      continue;
    }
    if (typeof val === 'string' || typeof val === 'boolean') {
      flags[camelToKebab(camelKey)] = val;
    }
  }

  return {
    cmd,
    positional: [...program.args],
    flags,
  };
}
