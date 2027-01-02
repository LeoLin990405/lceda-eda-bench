import type { DeratingProfile } from './fab-verify.js';
import type { ParsedComponent, ParsedNetlist } from './netlist-parser.js';
import type { Box2DMm, WorldComponentBodyMm } from './pcb-geometry-deep.js';
import type { ParsedPcbGeometry, PcbComponentPlacement } from './pcb-layout-quality.js';
import type { LayerResult } from './types.js';

type Finding = LayerResult['findings'][number];

export interface EnclosureHeightZone {
  id: string;
  description?: string;
  box: Box2DMm;
  maxHeightMm: number;
  layerId?: number;
}

export interface ConnectorEnvelopeRule {
  designator: string;
  matingBox: Box2DMm;
  minClearanceMm?: number;
  plugHeightMm?: number;
  layerId?: number;
}

export type MechanicalEvidenceSource = 'courtyard' | 'explicit_rule' | 'fallback_box';
export type PhysicalGateStatus = 'PASS' | 'WARN' | 'NEEDS_SIGN_OFF' | 'FAIL' | 'ERROR' | 'SKIPPED';

export interface MechanicalInterferenceItem {
  kind: 'height' | 'connector_interference' | 'connector_clearance' | 'board_edge_overhang';
  designator: string;
  neighborDesignator?: string;
  zoneId?: string;
  measuredMm: number;
  limitMm: number;
  overlapVolumeMm3?: number;
  layerId: number;
  evidenceSource: MechanicalEvidenceSource;
}

export interface MechanicalFitInput {
  pcb?: ParsedPcbGeometry | null;
  netlist?: ParsedNetlist | null;
  enclosureCeilingMm?: number;
  heightZones?: EnclosureHeightZone[];
  connectorRules?: ConnectorEnvelopeRule[];
  minPlugClearanceMm?: number;
  profile?: DeratingProfile;
  boardOutlineBox?: Box2DMm | null;
}

export interface MechanicalFitResult {
  status: 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED';
  physicalGateStatus: PhysicalGateStatus;
  passed: boolean;
  profile: DeratingProfile;
  componentsAnalyzed: number;
  connectorsChecked: number;
  heightViolations: number;
  interferenceCount: number;
  confirmedErrorCount: number;
  unconfirmedFallbackCount: number;
  items: MechanicalInterferenceItem[];
  findings: LayerResult['findings'];
  summary: string;
}

const PROFILE_MIN_PLUG_CLEARANCE_MM: Record<DeratingProfile, number> = {
  desktop: 0.3,
  strict: 0.4,
  automotive: 0.5,
};

const DEFAULT_SMD_HEIGHT_MM = 1.5;
const DEFAULT_PLUG_HEIGHT_MM = 4.5;
const OVERHANG_LIMIT_MM = 0.15;
const EPS_MM = 1e-6;
const FALLBACK_HALF_SIZE_MM = 1.0;

const CONNECTOR_DES_RE = /^(?:J|USB|CN|CON|P)\d+/i;
const CONNECTOR_TEXT_RE = /(?:USB|TYPE-?C|JST|HDR|HEADER|CONN|RJ45|HDMI|JACK|SH1\.0|PH2\.0|XH2\.54|DC-?JACK)/i;
const MOUNTING_DES_RE = /^(?:H|MH|MTG|FID|MP)\d+/i;
const MOUNTING_TEXT_RE = /(?:MOUNT(?:ING)?[-_\s]?HOLE|FIDUCIAL|STANDOFF|SCREW[-_\s]?HOLE|TOOLING[-_\s]?HOLE|(?:^|[^A-Z0-9])NPTH(?:$|[^A-Z0-9]))/i;

/** Ordered JEDEC/JLCPCB mechanical Z-height catalog (specific envelopes before generic ones). */
const HEIGHT_CATALOG: ReadonlyArray<readonly [RegExp, number]> = [
  [/(?:^|[^A-Z0-9])(?:USB[-_\s]?C|TYPE[-_\s]?C)(?:$|[^A-Z0-9])/i, 3.35],
  [/(?:^|[^A-Z0-9])(?:MICRO[-_\s]?USB|USB[-_\s]?MICRO)(?:$|[^A-Z0-9])/i, 2.9],
  [/(?:^|[^A-Z0-9])(?:USB[-_\s]?A|USB[-_\s]?TYPE[-_\s]?A|TYPE[-_\s]?A[-_\s]?USB)(?:$|[^A-Z0-9])/i, 7.0],
  [/(?:JST[-_\s]?XH|(?:^|[^A-Z0-9])(?:XH[-_\s]?2\.?54|[BS]\d+B-XH)(?:$|[^A-Z0-9]))/i, 5.8],
  [/(?:JST[-_\s]?PH|(?:^|[^A-Z0-9])(?:PH[-_\s]?2\.?0|[BS]\d+B-PH)(?:$|[^A-Z0-9]))/i, 4.5],
  [/(?:JST[-_\s]?SH|(?:^|[^A-Z0-9])(?:SH[-_\s]?1\.?0|SM\d+B-SRSS|QWIIC|STEMMA[-_\s]?QT)(?:$|[^A-Z0-9]))/i, 3.0],
  [/(?:(?:HDR|HEADER|PINHEADER|PIN[-_\s]?HDR)[^\n]*2\.54|2\.54[^\n]*(?:HDR|HEADER|PIN)|(?:^|[^A-Z0-9])P2\.54(?:$|[^A-Z0-9]))/i, 8.5],
  [/(?:^|[^A-Z0-9])TO[-_\s]?220(?:$|[^A-Z0-9])/i, 9.5],
  [/(?:^|[^A-Z0-9])(?:TO[-_\s]?252|D-?PAK)(?:$|[^A-Z0-9])/i, 2.4],
  [/(?:ELECTROLYTIC|AL[-_\s]?CAP|CAP[-_\s]?(?:RADIAL|TH|ELEC|AE)|RADIAL[-_\s]?CAP|(?:^|[^A-Z0-9])(?:CP[-_]?RADIAL|ELEC)(?:$|[^A-Z0-9]))/i, 6.5],
  [/(?:TACT(?:ILE)?(?:[-_\s]?SW(?:ITCH)?)?|PUSH[-_\s]?BUTTON|SW[-_\s]?(?:TACT|PUSH|SMD|TH)|KEY[-_\s]?SMD)/i, 4.3],
  [/(?:^|[^A-Z0-9])SOT[-_\s]?223(?:$|[^A-Z0-9])/i, 1.8],
  [/(?:^|[^A-Z0-9])SOT[-_\s]?23(?:$|[^A-Z0-9])/i, 1.15],
  [/(?:^|[^A-Z0-9])SOD[-_\s]?323(?:$|[^A-Z0-9])/i, 1.1],
  [/(?:^|[^A-Z0-9])SOD[-_\s]?123(?:$|[^A-Z0-9])/i, 1.35],
  [/(?:^|[^A-Z0-9])(?:DO-?214AA|SMB(?=$|[^A-Z0-9])|SMBJ\d)/i, 2.6],
  [/(?:^|[^A-Z0-9])(?:DO-?214AC|SMA(?=$|[^A-Z0-9])|SMAJ\d)/i, 2.4],
  [/(?:^|[^A-Z0-9])(?:H?TSSOP|SSOP|MSOP)(?:[-_\s]?\d+)?(?:$|[^A-Z0-9])/i, 1.2],
  [/(?:^|[^A-Z0-9])(?:SOIC|ESOP|HSOP|SOP)(?:[-_\s]?\d+)?(?:$|[^A-Z0-9])/i, 1.75],
  [/(?:^|[^A-Z0-9])(?:LQFP|TQFP|QFP)(?:[-_\s]?\d+)?(?:$|[^A-Z0-9])/i, 1.6],
  [/(?:^|[^A-Z0-9])(?:[WVU]?QFN|U?DFN|WSON)(?:[-_\s]?\d+)?(?:$|[^A-Z0-9])/i, 0.9],
  [/(?:CRYSTAL|XTAL|OSC[-_\s]?SMD|HC-?49S|SMD[-_\s]?(?:3225|2520|5032))/i, 1.0],
  [/(?:^|[^0-9])0201(?:[^0-9]|$)/, 0.3],
  [/(?:^|[^0-9])0402(?:[^0-9]|$)|L1\.0[-_]W0\.5/i, 0.4],
  [/(?:^|[^0-9])0603(?:[^0-9]|$)|L1\.6[-_]W0\.8/i, 0.55],
  [/(?:^|[^0-9])0805(?:[^0-9]|$)|L2\.0[-_]W1\.25/i, 0.85],
  [/(?:^|[^0-9])1206(?:[^0-9]|$)|L3\.2[-_]W1\.6/i, 1.1],
  [/(?:^|[^0-9])1210(?:[^0-9]|$)|L3\.2[-_]W2\.5/i, 1.5],
  [/(?:INDUCTOR|CHOKE|IND[-_\s]?(?:SMD|TH)|CDRH|SWPA|(?:^|[^A-Z0-9])NR\d{4}(?:$|[^A-Z0-9]))/i, 3.0],
];

const KIND_ORDER: Record<MechanicalInterferenceItem['kind'], number> = {
  height: 0,
  connector_interference: 1,
  connector_clearance: 2,
  board_edge_overhang: 3,
};

interface ResolvedComponent {
  designator: string; normKey: string; footprintTitle: string; value: string; description: string;
  layerId: number; box: Box2DMm; heightMm: number; bodySource: 'courtyard' | 'fallback_box';
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const normDes = (d: string): string => d.trim().toUpperCase();
const cmpNat = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });
const layersInteract = (a: number, b: number | undefined): boolean => b === undefined || a === b || a === 12 || b === 12;
const isConnector = (c: Pick<ResolvedComponent, 'designator' | 'footprintTitle' | 'value' | 'description'>): boolean =>
  CONNECTOR_DES_RE.test(c.designator) || CONNECTOR_TEXT_RE.test(`${c.footprintTitle} ${c.value} ${c.description}`);
const isMounting = (c: Pick<ResolvedComponent, 'designator' | 'footprintTitle' | 'value' | 'description'>): boolean =>
  MOUNTING_DES_RE.test(c.designator) || MOUNTING_TEXT_RE.test(`${c.footprintTitle} ${c.value} ${c.description}`);

function matchHeightText(text: string): number | null {
  if (!text.trim()) return null;
  for (const [re, h] of HEIGHT_CATALOG) if (re.test(text)) return h;
  return null;
}

/** Infers conservative physical Z-height (mm) from standard JEDEC/JLCPCB mechanical envelopes. */
export function inferComponentHeightMm(comp: {
  designator: string; footprintTitle?: string; value?: string; description?: string;
}): { heightMm: number; source: 'catalog' | 'default' } {
  const fp = (comp.footprintTitle ?? '').trim();
  const fpHit = matchHeightText(fp);
  if (fpHit !== null) return { heightMm: fpHit, source: 'catalog' };
  const blob = `${fp} ${comp.value ?? ''} ${comp.description ?? ''}`.trim();
  const blobHit = matchHeightText(blob);
  if (blobHit !== null) return { heightMm: blobHit, source: 'catalog' };
  const des = comp.designator.trim();
  if (/^C(?:P)?\d+/i.test(des) && /(?:^|[^A-Z0-9])RADIAL(?:$|[^A-Z0-9])/i.test(blob)) return { heightMm: 6.5, source: 'catalog' };
  if (/^Y\d+/i.test(des) && /(?:MHz|kHz|SMD)/i.test(blob)) return { heightMm: 1.0, source: 'catalog' };
  if (/^L\d+/i.test(des) && /(?:\d+(?:\.\d+)?\s*[nuµμm]?H(?:$|[^A-Z0-9])|COIL)/i.test(blob)) return { heightMm: 3.0, source: 'catalog' };
  return { heightMm: DEFAULT_SMD_HEIGHT_MM, source: 'default' };
}

/** Exact 2D axis-aligned box-to-box edge distance in mm (`0` when touching or overlapping). */
export function boxEdgeDistanceMm(a: Box2DMm, b: Box2DMm): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

function boxOverlapAreaMm2(a: Box2DMm, b: Box2DMm): number {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function boxOverhangMm(c: Box2DMm, o: Box2DMm): number {
  return Math.max(0, o.minX - c.minX, c.maxX - o.maxX, o.minY - c.minY, c.maxY - o.maxY);
}

function extractResolvedComponents(pcb: ParsedPcbGeometry, netlist?: ParsedNetlist | null): ResolvedComponent[] {
  const netByKey = new Map<string, ParsedComponent>();
  for (const nc of netlist?.componentsByDesignator.values() ?? []) netByKey.set(normDes(nc.designator), nc);
  const placeByKey = new Map<string, PcbComponentPlacement>();
  for (const p of pcb.components ?? []) placeByKey.set(normDes(p.designator), p);
  for (const [k, p] of Object.entries(pcb.componentsByDesignator ?? {})) {
    const key = normDes(k);
    if (!placeByKey.has(key)) placeByKey.set(key, p);
  }
  const bodyByKey = new Map<string, WorldComponentBodyMm>();
  for (const b of pcb.deep?.componentBodies ?? []) bodyByKey.set(normDes(b.designator), b);
  const thtKeys = new Set<string>();
  for (const pad of pcb.deep?.worldPads ?? []) if (pad.layerId === 12) thtKeys.add(normDes(pad.designator));

  const out: ResolvedComponent[] = [];
  for (const key of new Set<string>([...bodyByKey.keys(), ...placeByKey.keys()])) {
    const body = bodyByKey.get(key);
    const place = placeByKey.get(key);
    const nc = netByKey.get(key);
    const designator = (body?.designator ?? place?.designator ?? nc?.designator ?? key).trim();
    const footprintTitle = (body?.footprintTitle || nc?.footprintName || '').trim();
    const value = (nc?.value || nc?.comment || '').trim();
    const description = [nc?.deviceName, nc?.description, nc?.manufacturerPart].filter(Boolean).join(' ').trim();
    const isTht = thtKeys.has(key) || body?.layerId === 12 || place?.layerId === 12;
    const layerId = isTht ? 12 : (body?.layerId ?? place?.layerId ?? 1);
    const bodySource: 'courtyard' | 'fallback_box' = body ? 'courtyard' : 'fallback_box';
    const box: Box2DMm = body
      ? { minX: body.box.minX, minY: body.box.minY, maxX: body.box.maxX, maxY: body.box.maxY }
      : {
          minX: round3((place?.xMm ?? 0) - FALLBACK_HALF_SIZE_MM),
          minY: round3((place?.yMm ?? 0) - FALLBACK_HALF_SIZE_MM),
          maxX: round3((place?.xMm ?? 0) + FALLBACK_HALF_SIZE_MM),
          maxY: round3((place?.yMm ?? 0) + FALLBACK_HALF_SIZE_MM),
        };
    const { heightMm } = inferComponentHeightMm({ designator, footprintTitle, value, description });
    out.push({ designator, normKey: key, footprintTitle, value, description, layerId, box, heightMm, bodySource });
  }
  return out.sort((a, b) => cmpNat(a.designator, b.designator));
}

/** Auto-detects board connectors and builds default 2.5D/3D mating-envelope keepout rules. */
export function detectConnectorMatingZones(
  pcb: ParsedPcbGeometry,
  netlist?: ParsedNetlist | null,
  opts?: { minClearanceMm?: number; plugHeightMm?: number },
): ConnectorEnvelopeRule[] {
  const minPlugHeight = opts?.plugHeightMm ?? DEFAULT_PLUG_HEIGHT_MM;
  const rules: ConnectorEnvelopeRule[] = [];
  for (const comp of extractResolvedComponents(pcb, netlist)) {
    if (!isConnector(comp)) continue;
    const rule: ConnectorEnvelopeRule = {
      designator: comp.designator,
      matingBox: { ...comp.box },
      plugHeightMm: round3(Math.max(comp.heightMm, minPlugHeight)),
      layerId: comp.layerId,
    };
    if (opts?.minClearanceMm !== undefined) rule.minClearanceMm = opts.minClearanceMm;
    rules.push(rule);
  }
  return rules;
}

/**
 * Pure 2.5D/3D Mechanical Assembly, Enclosure Rib Ceiling & Connector Plug Keepout Auditor
 * (PrimePCB `Fits` pillar; SPEC-01 / INV-SDD-1).
 */
export function evaluateMechanicalFit(input: MechanicalFitInput): MechanicalFitResult {
  const profile: DeratingProfile = input.profile ?? 'desktop';
  if (!input.pcb) {
    return {
      status: 'SKIPPED', physicalGateStatus: 'SKIPPED', passed: true, profile, componentsAnalyzed: 0, connectorsChecked: 0,
      heightViolations: 0, interferenceCount: 0, confirmedErrorCount: 0, unconfirmedFallbackCount: 0,
      items: [], findings: [], summary: 'Mechanical fit audit skipped: missing PCB geometry.',
    };
  }

  const components = extractResolvedComponents(input.pcb, input.netlist);
  const compByKey = new Map(components.map((c) => [c.normKey, c]));
  const defaultClearanceMm = input.minPlugClearanceMm ?? PROFILE_MIN_PLUG_CLEARANCE_MM[profile];
  const entries: Array<{ item: MechanicalInterferenceItem; finding: Finding }> = [];

  // 1. Global enclosure ceiling & localized enclosure rib height zones
  if (input.enclosureCeilingMm !== undefined && Number.isFinite(input.enclosureCeilingMm)) {
    const ceilingMm = input.enclosureCeilingMm;
    for (const comp of components) {
      if (comp.heightMm > ceilingMm + EPS_MM) {
        entries.push({
          item: { kind: 'height', designator: comp.designator, zoneId: 'enclosure_ceiling', measuredMm: round3(comp.heightMm), limitMm: round3(ceilingMm), layerId: comp.layerId, evidenceSource: 'explicit_rule' },
          finding: {
            severity: 'error', code: 'MECH_HEIGHT_EXCEEDED', location: `${comp.designator} (enclosure_ceiling)`,
            message: `Component ${comp.designator} (${comp.footprintTitle || 'SMD'}, height ${comp.heightMm.toFixed(3)} mm) exceeds enclosure ceiling ${ceilingMm.toFixed(3)} mm on layer ${comp.layerId}.`,
          },
        });
      }
    }
  }

  for (const zone of [...(input.heightZones ?? [])].sort((a, b) => cmpNat(a.id, b.id))) {
    for (const comp of components) {
      if (!layersInteract(comp.layerId, zone.layerId) || boxOverlapAreaMm2(comp.box, zone.box) <= EPS_MM) continue;
      if (comp.heightMm > zone.maxHeightMm + EPS_MM) {
        entries.push({
          item: { kind: 'height', designator: comp.designator, zoneId: zone.id, measuredMm: round3(comp.heightMm), limitMm: round3(zone.maxHeightMm), layerId: comp.layerId, evidenceSource: 'explicit_rule' },
          finding: {
            severity: 'error', code: 'MECH_HEIGHT_EXCEEDED', location: `${comp.designator} (${zone.id})`,
            message: `Component ${comp.designator} (${comp.footprintTitle || 'SMD'}, height ${comp.heightMm.toFixed(3)} mm) exceeds enclosure height zone "${zone.id}"${zone.description ? ` (${zone.description})` : ''} ceiling ${zone.maxHeightMm.toFixed(3)} mm on layer ${comp.layerId}.`,
          },
        });
      }
    }
  }

  // 2. Connector plug mating-envelope interference & edge-to-edge clearance audit
  const explicitRules = input.connectorRules ?? [];
  const explicitKeys = new Set(explicitRules.map((r) => normDes(r.designator)));
  const mergedRules: Array<ConnectorEnvelopeRule & { isExplicit: boolean }> = [
    ...explicitRules.map((r) => ({ ...r, isExplicit: true })),
    ...detectConnectorMatingZones(input.pcb, input.netlist)
      .filter((r) => !explicitKeys.has(normDes(r.designator)))
      .map((r) => ({ ...r, isExplicit: false })),
  ].sort((a, b) => cmpNat(a.designator, b.designator) || a.matingBox.minX - b.matingBox.minX || a.matingBox.minY - b.matingBox.minY);
  const connectorsChecked = new Set(mergedRules.map((r) => normDes(r.designator))).size;

  for (const rule of mergedRules) {
    const ruleKey = normDes(rule.designator);
    const connComp = compByKey.get(ruleKey);
    const ruleLayerId = rule.layerId ?? connComp?.layerId ?? 1;
    const rulePlugHeightMm = rule.plugHeightMm ?? Math.max(connComp?.heightMm ?? DEFAULT_SMD_HEIGHT_MM, DEFAULT_PLUG_HEIGHT_MM);
    const reqClearMm = rule.minClearanceMm ?? defaultClearanceMm;

    for (const comp of components) {
      if (comp.normKey === ruleKey || !layersInteract(comp.layerId, ruleLayerId)) continue;
      const effLayer = ruleLayerId !== 12 ? ruleLayerId : comp.layerId;
      const evidenceSource: MechanicalEvidenceSource = rule.isExplicit
        ? comp.bodySource === 'fallback_box' ? 'fallback_box' : 'explicit_rule'
        : connComp?.bodySource === 'courtyard' && comp.bodySource === 'courtyard' ? 'courtyard' : 'fallback_box';
      const fallbackNote = evidenceSource === 'fallback_box' ? ' [fallback 2x2mm box; verify real footprint courtyard]' : '';
      const overlapAreaMm2 = boxOverlapAreaMm2(rule.matingBox, comp.box);
      const overlapZMm = Math.min(rulePlugHeightMm, comp.heightMm);

      if (overlapAreaMm2 > EPS_MM && overlapZMm > 0) {
        const volMm3 = round3(overlapAreaMm2 * overlapZMm);
        entries.push({
          item: { kind: 'connector_interference', designator: rule.designator, neighborDesignator: comp.designator, measuredMm: 0, limitMm: round3(reqClearMm), overlapVolumeMm3: volMm3, layerId: effLayer, evidenceSource },
          finding: {
            severity: 'error', code: 'MECH_CONNECTOR_INTERFERENCE', location: `${rule.designator} <-> ${comp.designator}`,
            message: `Connector ${rule.designator} mating envelope interferes with ${comp.designator} on layer ${effLayer}: overlap volume ${volMm3.toFixed(3)} mm³ (area ${overlapAreaMm2.toFixed(3)} mm², Z=${overlapZMm.toFixed(3)} mm).${fallbackNote}`,
          },
        });
      } else {
        const gapMm = boxEdgeDistanceMm(rule.matingBox, comp.box);
        if (gapMm + EPS_MM < reqClearMm) {
          entries.push({
            item: { kind: 'connector_clearance', designator: rule.designator, neighborDesignator: comp.designator, measuredMm: round3(gapMm), limitMm: round3(reqClearMm), layerId: effLayer, evidenceSource },
            finding: {
              severity: 'error', code: 'MECH_CONNECTOR_CLEARANCE', location: `${rule.designator} <-> ${comp.designator}`,
              message: `Connector ${rule.designator} clearance to ${comp.designator} on layer ${effLayer} is ${gapMm.toFixed(3)} mm < ${reqClearMm.toFixed(3)} mm (${profile}).${fallbackNote}`,
            },
          });
        }
      }
    }
  }

  // 3. Board-edge overhang warning for non-connector / non-mounting components
  const outlineBox = input.boardOutlineBox ?? input.pcb.boardOutlineBoxMm ?? null;
  if (outlineBox) {
    for (const comp of components) {
      if (isConnector(comp) || isMounting(comp)) continue;
      const overhangMm = boxOverhangMm(comp.box, outlineBox);
      if (overhangMm > OVERHANG_LIMIT_MM + EPS_MM) {
        entries.push({
          item: { kind: 'board_edge_overhang', designator: comp.designator, measuredMm: round3(overhangMm), limitMm: OVERHANG_LIMIT_MM, layerId: comp.layerId, evidenceSource: comp.bodySource },
          finding: {
            severity: 'warn', code: 'MECH_BOARD_EDGE_OVERHANG', location: comp.designator,
            message: `Component ${comp.designator} (${comp.footprintTitle || 'SMD'}) protrudes ${overhangMm.toFixed(3)} mm outside board outline (> ${OVERHANG_LIMIT_MM.toFixed(3)} mm) on layer ${comp.layerId}.`,
          },
        });
      }
    }
  }

  entries.sort(
    (a, b) =>
      KIND_ORDER[a.item.kind] - KIND_ORDER[b.item.kind] ||
      cmpNat(a.item.designator, b.item.designator) ||
      cmpNat(a.item.neighborDesignator ?? '', b.item.neighborDesignator ?? '') ||
      cmpNat(a.item.zoneId ?? '', b.item.zoneId ?? '') ||
      a.item.layerId - b.item.layerId,
  );

  const items = entries.map((e) => e.item);
  const findings = entries.map((e) => e.finding);
  const heightViolations = items.filter((i) => i.kind === 'height').length;
  const interferenceCount = items.filter((i) => i.kind === 'connector_interference' || i.kind === 'connector_clearance').length;
  const errorEntries = entries.filter((e) => e.finding.severity === 'error');
  const confirmedErrorCount = errorEntries.filter((e) => e.item.evidenceSource !== 'fallback_box').length;
  const unconfirmedFallbackCount = errorEntries.filter((e) => e.item.evidenceSource === 'fallback_box').length;
  const hasErrors = errorEntries.length > 0;
  const hasWarns = entries.some((e) => e.finding.severity === 'warn');
  const status: MechanicalFitResult['status'] = hasErrors ? 'FAIL' : hasWarns ? 'WARN' : 'PASS';
  const physicalGateStatus: PhysicalGateStatus =
    confirmedErrorCount > 0 ? 'FAIL' : unconfirmedFallbackCount > 0 ? 'NEEDS_SIGN_OFF' : hasWarns ? 'WARN' : 'PASS';
  return {
    status, physicalGateStatus, passed: status !== 'FAIL', profile, componentsAnalyzed: components.length, connectorsChecked,
    heightViolations, interferenceCount, confirmedErrorCount, unconfirmedFallbackCount, items, findings,
    summary: `Mechanical fit audit ${status} (gate=${physicalGateStatus}; ${profile}; components=${components.length}, connectors=${connectorsChecked}, heightViolations=${heightViolations}, interferences=${interferenceCount}, confirmed=${confirmedErrorCount}, fallback=${unconfirmedFallbackCount}, warnings=${findings.filter((f) => f.severity === 'warn').length}).`,
  };
}
