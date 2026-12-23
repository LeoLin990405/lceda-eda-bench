import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface Eprj3ProjectFiles {
  projectDir: string;
  eprj3Path: string;
  projectName: string;
  esch2Files: string[];
  epcb2Files: string[];
}

export async function discoverEprj3Files(eprj3Path: string): Promise<Eprj3ProjectFiles> {
  const absPath = path.resolve(eprj3Path);
  const projectDir = path.dirname(absPath);
  const raw = await readFile(absPath, 'utf8');
  const manifest = JSON.parse(raw) as { name?: string };

  const esch2Files: string[] = [];
  const epcb2Files: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile()) {
        if (ent.name.endsWith('.esch2')) esch2Files.push(full);
        else if (ent.name.endsWith('.epcb2')) epcb2Files.push(full);
      }
    }
  }

  await walk(path.join(projectDir, 'sch'));
  await walk(path.join(projectDir, 'pcb'));

  esch2Files.sort();
  epcb2Files.sort();

  return {
    projectDir,
    eprj3Path: absPath,
    projectName: manifest.name ?? path.basename(absPath, '.eprj3'),
    esch2Files,
    epcb2Files,
  };
}

export interface ParsedPin {
  number: string;
  name: string;
  net: string;
}

export interface ParsedComponent {
  uniqueId: string;
  designator: string;
  value: string;
  comment: string;
  deviceName: string;
  manufacturerPart: string;
  supplierPart: string;
  footprintName: string;
  jlcPartClass: string;
  pins: ParsedPin[];
}

export interface ParsedNetlist {
  version: string;
  projectId: string;
  componentsByDesignator: Map<string, ParsedComponent>;
  nets: Map<string, Array<{ designator: string; pinNumber: string; pinName: string }>>;
}

interface RawJlcNetlist {
  version?: string;
  projectId?: string;
  components?: Record<
    string,
    {
      props?: Record<string, string>;
      pinInfoMap?: Record<
        string,
        {
          name?: string;
          number?: string;
          net?: string;
        }
      >;
    }
  >;
}

/**
 * Parses JLCEDA Pro v2.0.0 JSON netlist (.enet) into deterministic component & net graph structures.
 */
export function parseJlcNetlist(netlistText: string): ParsedNetlist {
  const data = JSON.parse(netlistText) as RawJlcNetlist;
  const componentsByDesignator = new Map<string, ParsedComponent>();
  const nets = new Map<string, Array<{ designator: string; pinNumber: string; pinName: string }>>();

  for (const [uid, comp] of Object.entries(data.components ?? {})) {
    const props = comp.props ?? {};
    const designator = (props.Designator ?? '').trim();
    if (!designator) continue;

    const pins: ParsedPin[] = [];
    for (const [pinKey, p] of Object.entries(comp.pinInfoMap ?? {})) {
      const number = String(p.number ?? pinKey).trim();
      const name = String(p.name ?? '').trim();
      const net = String(p.net ?? '').trim();
      pins.push({ number, name, net });
      if (net) {
        let bucket = nets.get(net);
        if (!bucket) {
          bucket = [];
          nets.set(net, bucket);
        }
        bucket.push({ designator, pinNumber: number, pinName: name });
      }
    }

    componentsByDesignator.set(designator, {
      uniqueId: uid,
      designator,
      value: (props.Value ?? '').trim(),
      comment: (props.Name ?? '').trim(),
      deviceName: (props.DeviceName ?? '').trim(),
      manufacturerPart: (props['Manufacturer Part'] ?? '').trim(),
      supplierPart: (props['Supplier Part'] ?? '').trim(),
      footprintName: (props.FootprintName ?? props['Supplier Footprint'] ?? '').trim(),
      jlcPartClass: (props['JLCPCB Part Class'] ?? '').trim(),
      pins,
    });
  }

  return {
    version: data.version ?? 'unknown',
    projectId: data.projectId ?? '',
    componentsByDesignator,
    nets,
  };
}

/**
 * Resolves the electrical net(s) connected to a pin matched by pinNumber or pinName (case-insensitive).
 * Returns all matched pin entries so multi-pin groups like Type-C VBUS/GND work deterministically.
 */
export function resolvePinMatches(
  netlist: ParsedNetlist,
  designator: string,
  pinQuery: string,
): ParsedPin[] {
  const comp = netlist.componentsByDesignator.get(designator);
  if (!comp) return [];
  const q = pinQuery.trim().toLowerCase();
  const byNumber = comp.pins.filter((p) => p.number.toLowerCase() === q);
  if (byNumber.length > 0) return byNumber;
  return comp.pins.filter((p) => p.name.toLowerCase() === q);
}

export interface BomRow {
  designators: string[];
  quantity: number;
  comment: string;
  value: string;
  footprint: string;
  manufacturerPart: string;
  supplierPart: string;
}

export function parseBomCsv(csvText: string): BomRow[] {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const delimiter = lines[0]!.includes('\t') ? '\t' : ',';
  const headers = lines[0]!.split(delimiter).map((h) => h.trim().replace(/^"|"$/g, ''));
  const idx = (name: string): number =>
    headers.findIndex((h) => h.toLowerCase() === name.toLowerCase());

  const iQty = idx('Quantity');
  const iComment = idx('Comment');
  const iDes = idx('Designator');
  const iFp = idx('Footprint');
  const iVal = idx('Value');
  const iMpn = idx('Manufacturer Part');
  const iLcsc = idx('Supplier Part');

  const rows: BomRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ''));
    const desRaw = iDes >= 0 ? (cols[iDes] ?? '') : '';
    const designators = desRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    rows.push({
      designators,
      quantity: iQty >= 0 ? Number(cols[iQty] ?? 0) || designators.length : designators.length,
      comment: iComment >= 0 ? (cols[iComment] ?? '') : '',
      value: iVal >= 0 ? (cols[iVal] ?? '') : '',
      footprint: iFp >= 0 ? (cols[iFp] ?? '') : '',
      manufacturerPart: iMpn >= 0 ? (cols[iMpn] ?? '') : '',
      supplierPart: iLcsc >= 0 ? (cols[iLcsc] ?? '') : '',
    });
  }
  return rows;
}
