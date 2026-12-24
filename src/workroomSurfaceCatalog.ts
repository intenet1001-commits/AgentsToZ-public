import {
  WORKROOM_SURFACE_CATALOG, WORKROOM_SURFACE_LIMITS, surfaceBytes, surfaceId, surfaceInputPath, surfaceKeys,
  surfaceRecord, type SurfaceCard, type SurfaceComponent, type SurfaceContextValue,
} from './workroomSurfaceProtocol';
import { surfaceButtonLabel, surfaceDisplayText, surfaceInputValue } from './workroomSurfaceLine';

type CardCommand = { op: 'create'; card: SurfaceCard } | { op: 'delete'; surfaceId: string };
type ValidationError = { code: string; path: string; message: string };
type CardResult = { ok: true; command: CardCommand } | { ok: false; errors: ValidationError[] };
const eventName = /^[A-Za-z0-9_.-]{1,40}$/u;
const contextLiteral = /^[A-Za-z0-9_.:-]{1,40}$/u;
const buttonVariants = new Set(['default', 'primary', 'borderless']);
const limits = WORKROOM_SURFACE_LIMITS;

function binding(value: unknown): { '@path': string } | null {
  const r = surfaceRecord(value);
  return r && surfaceKeys(r, ['@path']) && surfaceInputPath(r['@path']) ? { '@path': r['@path'] } : null;
}

function contextValue(value: unknown): SurfaceContextValue | null {
  if (typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') return contextLiteral.test(value) && surfaceDisplayText(value, 40) ? value : null;
  return binding(value);
}

function buttonEvent(raw: unknown): Extract<SurfaceComponent, { component: 'Button' }>['action']['event'] | null {
  const action = surfaceRecord(raw);
  const event = surfaceRecord(action?.event);
  if (!action || !surfaceKeys(action, ['event']) || !event || !surfaceKeys(event, ['name', 'context']) ||
      typeof event.name !== 'string' || !eventName.test(event.name) || !surfaceDisplayText(event.name, 40)) return null;
  if (event.context === undefined) return { name: event.name };
  const context = surfaceRecord(event.context);
  if (!context || Object.keys(context).length > 4) return null;
  const clean: Record<string, SurfaceContextValue> = Object.create(null);
  for (const [key, rawValue] of Object.entries(context)) {
    const value = contextValue(rawValue);
    if (!surfaceInputPath('/' + key) || key.includes('/') || !surfaceDisplayText(key, 40) || value === null) return null;
    clean[key] = value;
  }
  return { name: event.name, context: clean };
}

function normalizeComponent(raw: unknown): SurfaceComponent | null {
  const r = surfaceRecord(raw);
  if (!r || !surfaceId(r.id)) return null;
  const { id, component, child } = r;
  const keys = (extras: string[]) => surfaceKeys(r, ['id', 'component', ...extras]);
  switch (component) {
    case 'Column':
    case 'Row': {
      const children = r.children;
      return keys(['children']) && Array.isArray(children) && children.length <= limits.children &&
        children.every(surfaceId) ? { id, component, children: [...children] } : null;
    }
    case 'Card':
      return keys(['child']) && surfaceId(child) ? { id, component, child } : null;
    case 'Divider': {
      const axis = r.axis;
      return keys(['axis']) && (axis === undefined || axis === 'horizontal' || axis === 'vertical')
        ? { id, component, ...(axis && { axis }) } : null;
    }
    case 'Text': {
      const text = surfaceDisplayText(r.text, 600, true);
      return keys(['text']) && text ? { id, component, text } : null;
    }
    case 'TextField': {
      const label = surfaceDisplayText(r.label, 80);
      const value = binding(r.value);
      return keys(['label', 'value']) && label && value ? { id, component, label, value } : null;
    }
    case 'Button': {
      const event = buttonEvent(r.action);
      const variant = r.variant;
      return keys(['child', 'action', 'variant']) && surfaceId(child) && event &&
        (variant === undefined || typeof variant === 'string' && buttonVariants.has(variant))
        ? { id, component, child, action: { event } } : null;
    }
    default:
      return null;
  }
}

export function surfaceChildren(component: SurfaceComponent): readonly string[] {
  if ('children' in component) return component.children;
  if ('child' in component) return [component.child];
  return [];
}

function validTree(components: SurfaceComponent[]): boolean {
  const indexed = new Map(components.map(c => [c.id, c]));
  if (indexed.size !== components.length) return false;
  const visited = new Set<string>();
  function visit(id: string, depth: number, inCard: boolean): boolean {
    const node = indexed.get(id);
    if (!node || visited.has(id) || depth > limits.depth || inCard && node.component === 'Card') return false;
    visited.add(id);
    return surfaceChildren(node).every(child => visit(child, depth + 1, inCard || node.component === 'Card'));
  }
  return visit('root', 1, false) && visited.size === components.length;
}

function validInputsAndLabels(components: SurfaceComponent[]): boolean {
  const buttons = components.filter(c => c.component === 'Button');
  const fields = components.filter(c => c.component === 'TextField');
  if (!buttons.length || buttons.length > limits.buttons || fields.length > 1) return false;
  const fieldPath = fields[0]?.value['@path'];
  const indexed = new Map(components.map(c => [c.id, c]));
  const labels = new Set<string>();
  for (const button of buttons) {
    const label = indexed.get(button.child);
    if (label?.component !== 'Text' || !surfaceButtonLabel.test(label.text)) return false;
    const comparable = label.text.normalize('NFKC').trim().replace(/ +/g, ' ').toLowerCase();
    if (labels.has(comparable)) return false;
    labels.add(comparable);
    const paths = Object.values(button.action.event.context ?? {}).filter(v => typeof v === 'object');
    if (paths.length > 1 || paths.some(v => v['@path'] !== fieldPath)) return false;
  }
  return true;
}

function message(value: unknown, kind: string): Record<string, unknown> | null {
  const r = surfaceRecord(value);
  return r && r.version === '1.0' && surfaceKeys(r, ['version', kind]) ? surfaceRecord(r[kind]) : null;
}

function invalid(code: string, path = '/messages'): CardResult {
  return { ok: false, errors: [{ code, path, message: 'AI 카드가 워크룸 카드 규격에 맞지 않습니다.' }] };
}

export function normalizeSurfaceCard(value: unknown): SurfaceCard | null {
  const candidate = surfaceRecord(value);
  if (!candidate || !surfaceKeys(candidate, ['surfaceId', 'components']) || !surfaceId(candidate.surfaceId) ||
      !Array.isArray(candidate.components) || !candidate.components.length || candidate.components.length > limits.components) return null;
  const components: SurfaceComponent[] = [];
  let textLength = 0;
  for (const entry of candidate.components) {
    const component = normalizeComponent(entry);
    if (!component) return null;
    if (component.component === 'Text') textLength += [...component.text].length;
    components.push(component);
  }
  if (textLength > 3000 || !validTree(components) || !validInputsAndLabels(components)) return null;
  const card = { surfaceId: candidate.surfaceId, components };
  return surfaceBytes(JSON.stringify(card)) <= limits.card ? card : null;
}

export function parseSurfaceMessages(value: unknown): CardResult {
  if (!Array.isArray(value)) return invalid('message-envelope');
  if (value.length === 1) {
    const deletion = message(value[0], 'deleteSurface');
    return deletion && surfaceKeys(deletion, ['surfaceId']) && surfaceId(deletion.surfaceId)
      ? { ok: true, command: { op: 'delete', surfaceId: deletion.surfaceId } }
      : invalid('delete-envelope');
  }
  if (value.length !== 2) return invalid('message-envelope');
  const create = message(value[0], 'createSurface');
  const update = message(value[1], 'updateComponents');
  if (!create || !surfaceKeys(create, ['surfaceId', 'catalogId']) || create.catalogId !== WORKROOM_SURFACE_CATALOG ||
      !surfaceId(create.surfaceId) || !update || !surfaceKeys(update, ['surfaceId', 'components']) ||
      update.surfaceId !== create.surfaceId) return invalid('surface-envelope');
  const card = normalizeSurfaceCard({ surfaceId: create.surfaceId, components: update.components });
  return card ? { ok: true, command: { op: 'create', card } } : invalid('component-contract', '/messages/1/updateComponents/components');
}

export function resolveSurfacePress(card: SurfaceCard, componentId: string, values: Record<string, string> = {}) {
  const button = card.components.find(node => node.id === componentId);
  if (button?.component !== 'Button') return null;
  const label = card.components.find(node => node.id === button.child);
  if (label?.component !== 'Text') return null;
  const event = button.action.event;
  const bound = Object.values(event.context ?? {}).find(value => typeof value === 'object');
  const path = typeof bound === 'object' ? bound['@path'] : undefined;
  const keys = Object.keys(values);
  if (keys.length > (path ? 1 : 0) || keys.some(key => key !== path)) return null;
  const input = path && Object.hasOwn(values, path) ? surfaceInputValue(values[path]!) : undefined;
  if (input === null) return null;
  const context = Object.create(null) as Record<string, string | number | boolean>;
  for (const [key, value] of Object.entries(event.context ?? {})) {
    if (typeof value !== 'object') context[key] = value;
    else if (input !== undefined) context[key] = input;
  }
  return { label: label.text, input, event: event.name, context };
}
