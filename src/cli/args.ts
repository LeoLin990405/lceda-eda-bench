import { Command } from 'commander';

export interface ParsedCliArgs {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_OPTIONS: ReadonlyArray<[string, string]> = [
  ['agent', 'Native CLI agent ID for eval-skill (codex|claude|cursor|opencode|gemini)'],
  ['agent-name', 'BYO agent display name'],
  ['api-key-env', 'Environment variable holding provider API key'],
  ['base', 'Base project path for diff-judge'],
  ['base-url', 'Custom provider base URL'],
  ['baseline', 'Baseline run directory or vendor/model selector for compare-runs'],
  ['board', 'Fixture board name'],
  ['bom', 'BOM CSV file path'],
  ['by', 'Signer name or email for human sign-off ack'],
  ['byo-cmd', 'External BYO agent command template for eval-suite'],
  ['byo-name', 'External BYO agent display name for eval-suite'],
  ['cache', 'Disk cache JSON path for LCSC catalog lookups'],
  ['candidate', 'Candidate run directory or vendor/model selector for compare-runs'],
  ['ceiling-mm', 'Global enclosure Z-height ceiling in millimetres for check-fit'],
  ['certificate', 'Audit certificate HTML path for PCBA release pack'],
  ['cmd', 'External BYO agent shell command'],
  ['context-mode', 'Context management mode (raw|managed)'],
  ['contract', 'Firmware pin contract file (.h or .json)'],
  ['converter', 'Path to official kicad-to-easyeda-eprj3 convert-kicad.js script'],
  ['custom-cmd', 'Custom shell command for eval-skill'],
  ['debounce-ms', 'Debounce interval in milliseconds for eda-bench watch'],
  ['decisions', 'Decision ledger JSONL path'],
  ['designator', 'Comma-separated component designators for locate (e.g. R3,U1)'],
  ['doc-kind', 'Target canvas kind for locate (auto|sch|pcb)'],
  ['family', 'Fuzz fault family (auto|value|format|pcb)'],
  ['fixed', 'Comma-separated mechanically fixed designators for check-geometry (e.g. J1,USB1)'],
  ['from-report', 'Path to report.json to auto-extract findings & markers for locate'],
  ['gerber', 'Gerber ZIP archive path'],
  ['head', 'Head project path for diff-judge'],
  ['id', 'Decision record ID'],
  ['immutable', 'Comma-separated immutable designators'],
  ['item', 'Human sign-off item ID (e.g. SIGNOFF-ROUTED-SLOTS)'],
  ['key', 'Component attribute key'],
  ['kicad', 'Path to KiCad project directory for import-kicad'],
  ['limit', 'Maximum number of search results to return'],
  ['max-attempts', 'Maximum repair-loop attempts'],
  ['message', 'Optional toast banner message for locate'],
  ['min-clearance-mm', 'Minimum connector plug clearance in millimetres for check-fit'],
  ['model', 'Model identifier override'],
  ['net', 'Comma-separated net names for locate (e.g. VDD_3V3,I2C_SDA)'],
  ['netlist', 'Netlist .enet JSON file path for offline BOM optimization'],
  ['out', 'Output directory or file path'],
  ['out-dir', 'Output directory'],
  ['pattern', 'Regex pattern for attribute rule'],
  ['photo', 'Path to real-board DSLR photo (.jpg/.png/.webp) for optical BOM reconciliation'],
  ['pin', 'Comma-separated component_pin selectors for locate (e.g. U1_1,U1_2)'],
  ['pins', 'Pin list specification'],
  ['pnp', 'Pick & Place CSV/TSV path'],
  ['port', 'Local loopback HTTP port'],
  ['profile', 'Reliability derating profile for Fab Sign-Off Gate (desktop|strict|automotive)'],
  ['project', 'Path to .eprj3 file or project directory'],
  ['project-name', 'Output project name for import-kicad'],
  ['protocol', 'Provider API protocol override'],
  ['qty', 'Comma-separated PCBA batch quantities (default: 5,20,100)'],
  ['quote', 'Verbatim human provenance quote'],
  ['rationale', 'Engineering rationale for decision rule or human sign-off'],
  ['report', 'Path to report.json or audit-summary.json for suggest-fixes / export-pcba-pack'],
  ['reports-dir', 'Reports input directory'],
  ['rule-kind', 'Decision rule kind'],
  ['runs-dir', 'Runs directory'],
  ['seed', 'Deterministic integer seed'],
  ['session', 'Explicit JLCEDA Pro GUI session ID for locate'],
  ['severity', 'Indicator marker & toast severity (error|warn|info|success)'],
  ['signoff-store', 'SHA-256 hash-chained human sign-off ledger JSONL path'],
  ['skill', 'Path to target SKILL.md for eval-skill'],
  ['store', 'Decision ledger JSONL store path'],
  ['studio-url', 'Local EDA-Bench Studio base URL embedded into the .eext extension'],
  ['suite', 'Named benchmark suite profile (smoke-3|core-6|hard-4|industrial-4L|full-10)'],
  ['target', 'Target component designator or net'],
  ['target-type', 'Target type (component|net|global)'],
  ['task', 'Benchmark task ID'],
  ['tasks-dir', 'External JSON task pack directory'],
  ['timeout-ms', 'Per-arm timeout in milliseconds for eval-skill'],
  ['timeout-sec', 'Per-task timeout in seconds for BYO eval-suite runs'],
  ['title', 'Custom report or viewer title'],
  ['vendor', 'Provider vendor preset ID'],
  ['workspace', 'Workspace directory for Studio'],
  ['x-mm', 'PCB X coordinate in millimetres for locate indicator marker'],
  ['y-mm', 'PCB Y coordinate in millimetres for locate indicator marker'],
  ['zip', 'PCBA release pack ZIP path for verify-pcba-pack'],
];

const BOOLEAN_OPTIONS: ReadonlyArray<[string, string]> = [
  ['audit', 'Run 5-layer hardware audit immediately after KiCad import'],
  ['auto-lock-connectors', 'Automatically lock connectors and mounting holes (J*/USB*/CN*/CON*/MH*/H*) in check-geometry'],
  ['clear-markers', 'Clear canvas indicator markers, selection, and net highlights in locate'],
  ['fail-on-regression', 'Return non-zero exit code when compare-runs detects a regression'],
  ['headless-probe', 'Allow temporary isolated headless session probe in locate when no GUI window is open'],
  ['include-pcb', 'Enable PCB DRC, ratlines, Gerber/PnP DFM & SI/PI checks'],
  ['native-only', 'Query JLCEDA Pro native eda.lib_Device library only without 3rd-party mirror'],
  ['no-native-lib', 'Disable JLCEDA Pro native eda.lib_Device query and use mirror/cache only'],
  ['no-open', 'Do not auto-open browser when starting Studio'],
  ['no-verify-invoke', 'Skip live getCompanionStatus invoke check after extension install'],
  ['no-zoom', 'Do not pan/zoom editor viewport during locate'],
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
