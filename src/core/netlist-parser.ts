import { parse as parseCsvSync } from 'csv-parse/sync';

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
  description: string;
  voltageRatingRaw: string;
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
 * Pure parser for JLCEDA Pro v2.0.0 JSON netlist (.enet).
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
      description: (props.Description ?? '').trim(),
      voltageRatingRaw: (props.Voltage ?? props['Rated Voltage'] ?? '').trim(),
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
  const cleaned = csvText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];
  const firstLine = cleaned.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = firstLine.includes('\t') ? '\t' : ',';
  let records: string[][];
  try {
    records = parseCsvSync(cleaned, {
      delimiter,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true,
      trim: true,
    }) as string[][];
  } catch {
    // Handle JLCEDA Pro TSV exports containing unescaped inch quotes (e.g. "0.05" HEADER")
    records = cleaned
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) =>
        line.split(delimiter).map((cell) => {
          const t = cell.trim();
          return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).trim() : t;
        }),
      );
  }
  if (records.length < 2) return [];

  const headers = records[0]!;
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
  for (let i = 1; i < records.length; i++) {
    const cols = records[i]!;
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
